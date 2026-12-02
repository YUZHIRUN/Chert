import { owningRoot, pathKey, workspaceRootLabels } from './workspacePaths.js'

function directory(path, name, parent) {
  return {
    directory: true,
    path,
    key: 'directory:' + pathKey(path),
    name,
    parent,
    depth: parent ? parent.depth + 1 : 0,
    children: new Map(),
    count: 0,
  }
}

export function searchResultTree(paths, roots) {
  const labels = workspaceRootLabels(roots)
  const top = directory('', '', null)
  top.depth = -1
  const multiple = roots.length > 1
  for (const path of paths) {
    const root = owningRoot(path, roots) || ''
    const base = root.replaceAll('\\', '/').replace(/\/+$/, '')
    const relative = path.replaceAll('\\', '/').slice(base.length).replace(/^\/+/, '')
    const parts = relative.split('/')
    let parent = top
    let prefix = base
    if (multiple) {
      const key = pathKey(root)
      if (!top.children.has(key))
        top.children.set(key, directory(root.replaceAll('\\', '/'), labels.get(root) || root, top))
      parent = top.children.get(key)
      parent.count++
    }
    for (const part of parts.slice(0, -1)) {
      prefix += '/' + part
      const key = pathKey(prefix)
      if (!parent.children.has(key)) parent.children.set(key, directory(prefix, part, parent))
      parent = parent.children.get(key)
      parent.count++
    }
    parent.children.set(pathKey(path), {
      directory: false,
      path,
      key: path,
      name: parts.at(-1),
      parent,
      depth: parent.depth + 1,
    })
  }
  return top
}

// A collapsed directory occupies a page slot in place of its descendants.
// Paging the leaves lets us recover clickable ancestor headings even halfway through a large folder.
export function visibleSearchLeaves(root, isOpen) {
  const leaves = []
  const stack = []
  function pushChildren(parent) {
    const folders = []
    const files = []
    for (const item of parent.children.values()) (item.directory ? folders : files).push(item)
    for (let index = files.length - 1; index >= 0; index--) stack.push(files[index])
    for (let index = folders.length - 1; index >= 0; index--) stack.push(folders[index])
  }
  pushChildren(root)
  while (stack.length) {
    const item = stack.pop()
    if (item.directory && isOpen(item)) pushChildren(item)
    else leaves.push(item)
  }
  return leaves
}

export function searchPageRows(leaves) {
  const rows = []
  const seen = new Set()
  for (const item of leaves) {
    const parents = []
    for (
      let parent = item.parent;
      parent && parent.depth >= 0 && !seen.has(parent);
      parent = parent.parent
    )
      parents.push(parent)
    for (const parent of parents.reverse()) {
      rows.push(parent)
      seen.add(parent)
    }
    rows.push(item)
    seen.add(item)
  }
  return rows
}
