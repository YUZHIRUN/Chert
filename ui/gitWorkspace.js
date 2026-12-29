import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { pathKey, within } from './workspacePaths.js'
import { errorText, operationFailure } from './noticeMessage.js'

export function gitParentPath(path) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

export function gitMark(entry) {
  if (entry.conflict) return 'U'
  return entry.worktree === '.' ? entry.index : entry.worktree
}

export function gitError(error) {
  return errorText(error)
}

const actionNames = {
  status: '读取 Git 状态', options: '读取分支和远端', history: '读取提交历史',
  commitDetails: '读取提交详情', diff: '读取文件差异', stage: '暂存文件', unstage: '取消暂存',
  blame: '读取逐行追溯', worktrees: '读取 Git 工作树', conflict: '读取合并冲突', resolveConflict: '标记冲突已解决',
  stageAll: '批量暂存', stageTracked: '暂存已跟踪变更', unstageAll: '批量取消暂存',
  commit: '提交变更', commitSelected: '提交所选变更', discard: '放弃变更', switch: '切换分支', createBranch: '创建分支',
  mergeBranch: '合并分支', renameBranch: '重命名分支', deleteBranch: '删除本地分支',
  stashes: '读取储藏记录', stashTracked: '储藏已跟踪变更', stashAll: '储藏全部变更',
  applyStash: '应用储藏', fetch: '获取远端更新', pull: '拉取远端更新', push: '推送分支',
}

export function gitProblem(error, action) {
  const detail = gitError(error)
  const operation = actionNames[action] || 'Git 操作'
  if (/could not read (?:Username|Password)|terminal prompts disabled|authentication failed|permission denied \(publickey|returned error: (?:401|403)/i.test(detail)) {
    return {
      title: 'Git 认证失败',
      description: operation + '时无法完成远端认证。请检查本机 Git 凭据和仓库访问权限。',
      detail,
    }
  }
  if (/not a git repository|repository .+ not found|does not appear to be a git repository|Could not read from remote repository/i.test(detail)) {
    return {
      title: operation + '失败',
      description: '无法访问该仓库。请检查远端地址和仓库访问权限。',
      detail,
    }
  }
  if (/could not resolve (?:host|hostname)|failed to connect|connection (?:timed out|refused)|SSL certificate/i.test(detail)) {
    return {
      title: operation + '失败',
      description: '无法连接远端。请检查网络、远端地址或证书。',
      detail,
    }
  }
  if (['createBranch', 'renameBranch'].includes(action) && /is not a valid (?:branch|ref) name/i.test(detail)) {
    return {
      title: '分支名称无效',
      description: '请输入有效的分支名，例如 feature/example。',
      detail,
    }
  }
  if (['createBranch', 'renameBranch'].includes(action) && /branch named .+ already exists/i.test(detail)) {
    return {
      title: '分支名称已存在',
      description: '请输入其他分支名称。',
      detail,
    }
  }
  return operationFailure(detail, operation + '失败')
}

const success = {
  stage: '已暂存。', unstage: '已取消暂存。', stageAll: '已全部暂存。',
  unstageAll: '已取消全部暂存。', stageTracked: '已暂存已跟踪变更。', commit: '提交已创建。',
  commitSelected: '所选变更已提交。', discard: '已放弃所选变更。', resolveConflict: '已标记为已解决。',
  mergeBranch: '分支已合并。', renameBranch: '分支已重命名。', deleteBranch: '本地分支已删除。',
  createBranch: '已创建分支。', stashTracked: '已储藏已跟踪变更。', stashAll: '已储藏全部变更。',
  applyStash: '已应用储藏。',
  switch: '已切换分支。', fetch: '已获取远端更新。', pull: '已拉取。', push: '已推送。',
}

export function useGitWorkspace(roots, preferredRoot, request, onWorktreeChange, notify) {
  const repositories = shallowRef(new Map())
  const parentKey = folder => 'chert.git.parent.' + pathKey(folder)
  const parents = new Map()
  const candidates = computed(() => new Map([...repositories.value]
    .filter(([, value]) => value.parentRoot)
    .map(([folder, value]) => [folder, value.parentRoot])))
  const selected = ref('')
  const directory = computed(() => {
    if (roots.value.includes(selected.value)) return selected.value
    if (roots.value.includes(preferredRoot.value)) return preferredRoot.value
    return roots.value[0]
  })
  const result = computed(() => repositories.value.get(directory.value))
  const repository = computed(() => result.value?.repository)
  const busy = ref('')
  const feedback = ref('')
  const error = shallowRef(null)
  const scheduled = new Set()
  const queued = new Set()
  let timer, pending
  let disposed = false

  function refresh(directories = roots.value) {
    if (disposed) return
    for (const folder of directories) if (roots.value.includes(folder)) queued.add(folder)
    if (pending || !queued.size) return pending
    pending = (async () => {
      while (queued.size && !disposed) {
        const batch = [...queued]
        queued.clear()
        const updates = await Promise.all(batch.map(async (folder) => {
          const parentRoot = parents.get(folder)
          try {
            const result = await request(folder, 'status', { parentRoot })
            const value = result?.parentRoot ? { parentRoot: result.parentRoot } : { repository: result }
            return [folder, value, parentRoot]
          } catch (cause) {
            return [folder, { error: gitError(cause) }, parentRoot]
          }
        }))
        if (disposed) return
        const next = new Map(repositories.value)
        let changed = false
        for (const [folder, value, requestedParent] of updates) {
          if (!roots.value.includes(folder) || requestedParent !== parents.get(folder)) continue
          const previous = next.get(folder)
          if (requestedParent && !value.error && (!value.repository || pathKey(value.repository.root) !== pathKey(requestedParent))) {
            parents.delete(folder)
            localStorage.removeItem(parentKey(folder))
          }
          if (previous && previous.error === value.error && previous.parentRoot === value.parentRoot &&
            previous.repository?.root === value.repository?.root &&
            previous.repository?.status.signature === value.repository?.status.signature) continue
          if (value.error && previous?.error !== value.error)
            notify(gitProblem(value.error, 'status'))
          next.set(folder, value)
          changed = true
        }
        if (changed) repositories.value = next
      }
    })().finally(() => { pending = null })
    return pending
  }

  function chooseParent(folder, parentRoot, use) {
    if (!roots.value.includes(folder) || busy.value) return
    const current = repositories.value.get(folder)
    if (use) {
      if (current?.parentRoot !== parentRoot || !within(folder, parentRoot)) return
      localStorage.setItem(parentKey(folder), parentRoot)
      parents.set(folder, parentRoot)
    } else {
      if (current?.repository?.root !== parentRoot || !within(folder, parentRoot)) return
      localStorage.removeItem(parentKey(folder))
      parents.delete(folder)
    }
    const next = new Map(repositories.value)
    next.delete(folder)
    repositories.value = next
    return refresh([folder])
  }

  function schedule(paths) {
    const changed = paths?.map(pathKey)
    for (const folder of roots.value) {
      const root = pathKey(repositories.value.get(folder)?.repository?.root ?? folder)
      if (!changed?.length || changed.some((path) =>
        path === root || path.startsWith(root + '/') || root.startsWith(path + '/'),
      )) scheduled.add(folder)
    }
    if (!scheduled.size) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      const batch = [...scheduled]
      scheduled.clear()
      void refresh(batch)
    }, 200)
  }

  async function run(action, options = {}, inline = false, folder = directory.value) {
    if (!roots.value.includes(folder) || !repositoryFor(folder) || busy.value) return false
    busy.value = action
    error.value = null
    feedback.value = ''
    try {
      await request(folder, action, options)
      if (['switch', 'mergeBranch', 'pull', 'stashTracked', 'stashAll', 'applyStash', 'discard', 'resolveConflict'].includes(action) ||
        (action === 'createBranch' && options.checkout)) onWorktreeChange()
      const root = repositoryFor(folder)?.root
      await refresh(root ? roots.value.filter(project => repositoryFor(project)?.root === root) : [folder])
      if (directory.value === folder) feedback.value = success[action]
      return true
    } catch (cause) {
      if (['mergeBranch', 'applyStash', 'discard', 'resolveConflict'].includes(action)) onWorktreeChange()
      const problem = gitProblem(cause, action)
      if (inline && directory.value === folder) error.value = problem
      else notify(problem)
      await refresh([folder])
      return false
    } finally {
      busy.value = ''
    }
  }

  watch(roots, (current, previous) => {
    if (selected.value && !current.includes(selected.value)) selected.value = ''
    for (const folder of previous) {
      if (current.includes(folder)) continue
      parents.delete(folder)
      scheduled.delete(folder)
      queued.delete(folder)
    }
    if (previous.some((folder) => !current.includes(folder)))
      repositories.value = new Map([...repositories.value].filter(([folder]) => current.includes(folder)))
    const added = current.filter((folder) => !previous.includes(folder))
    for (const folder of added) {
      const parent = localStorage.getItem(parentKey(folder))
      if (parent && within(folder, parent)) parents.set(folder, parent)
    }
    void refresh(added)
  })
  watch(preferredRoot, folder => {
    if (folder && roots.value.includes(folder)) selected.value = ''
  })
  watch(directory, () => {
    error.value = null
    feedback.value = ''
  })
  onScopeDispose(() => {
    disposed = true
    clearTimeout(timer)
  })

  const marks = computed(() => {
    const current = new Map()
    for (const { repository } of repositories.value.values()) {
      if (!repository) continue
      for (const entry of repository.status.entries)
        current.set(pathKey(repository.root + '/' + entry.path), gitMark(entry))
    }
    return current
  })
  const ignored = computed(() => {
    const paths = new Set()
    for (const { repository } of repositories.value.values()) {
      if (!repository) continue
      for (const path of repository.status.ignored ?? [])
        paths.add(pathKey(repository.root + '/' + path))
    }
    return paths
  })
  const repositoryFor = (folder) => repositories.value.get(folder)?.repository
  const entriesFor = (folder) => repositoryFor(folder)?.status.entries ?? []
  return { selected, directory, result, repository, repositoryFor, candidates, chooseParent, marks, ignored, entriesFor, busy, feedback, error, refresh, schedule, run }
}
