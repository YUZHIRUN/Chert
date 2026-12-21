import { type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { Backend } from './backend.cjs'

export function within(folder: string, path: string) {
  const nested = relative(folder, path)
  return !isAbsolute(nested) && nested !== '..' && !nested.startsWith('..' + sep)
}

type FileListUpdate = { fileIndexCache?: string; fileListGeneration?: number; fileListBase?: number; fileChanges?: string[] }

export class WindowWorkspace {
  readonly backend: Backend
  roots: string[] = []
  readonly opened = new Set<string>()
  readonly gitParents = new Map<string, { root: string; files: Set<string> }>()
  private readonly folderWatches = new Map<string, FSWatcher>()
  private readonly fileWatches = new Map<string, FSWatcher>()
  private readonly changed = new Set<string>()
  private timer?: NodeJS.Timeout
  private structure = false
  private fileListRevision = 0
  private lastFileListRevision?: number
  private readonly fileChanges = new Set<string>()
  private deferRebuild?: NodeJS.Timeout
  private activeFileSearches = 0
  private fastFileScan = false
  private searchSerial = 0
  private readonly gitChanged = new Set<string>()

  constructor(private win: BrowserWindow, private cacheDirectory?: string) {
    this.backend = new Backend((packet) => {
      if (!win.isDestroyed()) win.webContents.send('chert:' + packet.event, packet)
    })
  }

  async root(path: string, append = false) {
    const folder = (await this.backend.request(append ? 'addRoot' : 'root', { path })) as string
    this.roots = append ? [...new Set([...this.roots, folder])] : [folder]
    for (const project of this.gitParents.keys()) {
      if (!this.roots.includes(project)) this.gitParents.delete(project)
    }
    this.updateWatches()
    return folder
  }

  async removeRoot(path: string) {
    this.roots = (await this.backend.request('removeRoot', { path })) as string[]
    this.gitParents.delete(path)
    this.updateWatches()
    return this.roots
  }

  async open(path: string, chosen = false) {
    const file = (await this.backend.request(chosen ? 'chosenFile' : 'open', { path })) as {
      path: string
    }
    this.track(file.path)
    return file
  }

  track(path: string) {
    this.opened.add(path)
    this.updateFileWatch(path)
  }

  closeFile(path: string) {
    this.opened.delete(path)
    this.fileWatches.get(path)?.close()
    this.fileWatches.delete(path)
    return this.backend.request('close', { path })
  }

  async move(operation: Promise<unknown>) {
    const result = (await operation) as { from: string; path: string }
    for (const path of [...this.opened]) {
      if (!within(result.from, path)) continue
      this.opened.delete(path)
      this.fileWatches.get(path)?.close()
      this.fileWatches.delete(path)
      this.track(join(result.path, relative(result.from, path)))
    }
    return result
  }

  private resetFileList() {
    clearTimeout(this.deferRebuild)
    this.deferRebuild = undefined
    this.fileListRevision++
    this.fastFileScan = false
    this.lastFileListRevision = undefined
    this.fileChanges.clear()
  }

  cancelSearch() {
    this.searchSerial++
    return this.backend.request('cancelSearch')
  }

  async searchFiles(refresh: boolean, search: (update: FileListUpdate) => Promise<unknown>) {
    const serial = ++this.searchSerial
    this.activeFileSearches++
    try {
      const update = this.fileListUpdate(refresh)
      const started = performance.now()
      if (this.cacheDirectory && update.fileListGeneration !== undefined) {
        const key = createHash('sha256').update(JSON.stringify(this.roots)).digest('hex')
        update.fileIndexCache = join(this.cacheDirectory, key + '.json')
      }
      const result = await search(update)
      // A cancelled first pass may return in milliseconds even for a very large project.
      if (serial === this.searchSerial && update.fileListGeneration !== undefined && update.fileListBase === undefined &&
          update.fileListGeneration === this.lastFileListRevision && !this.deferRebuild)
        this.fastFileScan = performance.now() - started < 500
      if (this.deferRebuild && result && typeof result === 'object' && !Array.isArray(result))
        return { ...result, pendingChanges: true }
      return result
    } finally {
      this.activeFileSearches--
    }
  }

  private fileListUpdate(refresh: boolean): FileListUpdate {
    if (refresh) this.resetFileList()
    if (!this.roots.every(root => [...this.folderWatches.keys()].some(folder => within(folder, root)))) return {}
    if (this.deferRebuild && this.lastFileListRevision !== undefined)
      return { fileListGeneration: this.lastFileListRevision }
    const update = {
      fileListGeneration: this.fileListRevision,
      fileListBase: this.lastFileListRevision,
      fileChanges: [...this.fileChanges],
    }
    this.lastFileListRevision = this.fileListRevision
    this.fileChanges.clear()
    return update
  }

  private change(path: string, structure: boolean, git = false) {
    if (structure && this.lastFileListRevision === undefined) this.fileListRevision++
    else if (structure) {
      const overflow = this.fileChanges.size >= 1024 || this.roots.includes(path)
      if (this.deferRebuild) this.deferRebuild.refresh()
      else if (overflow && this.fastFileScan) this.resetFileList()
      else if (overflow) {
        // Windows may omit paths during builds. Restarting every time would starve searches.
        this.fileChanges.clear()
        this.deferRebuild = setTimeout(() => {
          if (this.activeFileSearches) {
            this.deferRebuild?.refresh()
            return
          }
          this.resetFileList()
          if (!this.win.isDestroyed()) this.win.webContents.send('chert:filesChanged', { refreshFileIndex: true, paths: [] })
        }, 8000)
      } else {
        this.fileChanges.add(path)
        this.fileListRevision++
      }
    }
    if (git) this.gitChanged.add(path)
    else this.changed.add(path)
    this.structure ||= structure
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (!this.win.isDestroyed()) {
        this.win.webContents.send('chert:filesChanged', {
          paths: [...this.changed],
          structure: this.structure,
          pendingChanges: Boolean(this.deferRebuild),
          gitPaths: [...this.gitChanged],
          git: this.gitChanged.size > 0 && !this.changed.size,
        })
      }
      this.changed.clear()
      this.structure = false
      this.gitChanged.clear()
    }, 120)
  }

  private updateWatches() {
    this.resetFileList()
    const wanted = this.roots.filter(
      (root) => !this.roots.some((other) => other !== root && within(other, root)),
    )
    for (const [path, watcher] of this.folderWatches) {
      if (!wanted.includes(path)) {
        watcher.close()
        this.folderWatches.delete(path)
      }
    }
    for (const folder of wanted) {
      if (this.folderWatches.has(folder)) continue
      const report = (error: unknown) => {
        if (!this.win.isDestroyed()) {
          this.win.webContents.send('chert:filesChanged', {
            error: '无法监听工程目录。' + String(error),
          })
        }
      }
      try {
        const watcher = watch(folder, { recursive: true, persistent: false }, (event, name) => {
          if (this.folderWatches.get(folder) !== watcher) return
          const components = name?.split(/[\\/]/) ?? []
          const metadata = components.indexOf('.git')
          if (metadata !== -1) {
            if (['index', 'HEAD', 'config', 'packed-refs', 'refs'].includes(components[metadata + 1]))
              this.change(join(folder, ...components.slice(0, metadata)), false, true)
            return
          }
          this.change(name ? join(folder, name) : folder, event === 'rename' || !name)
        })
        this.folderWatches.set(folder, watcher)
        watcher.on('error', (error) => {
          if (this.folderWatches.get(folder) !== watcher) return
          watcher.close()
          this.folderWatches.delete(folder)
          this.resetFileList()
          report(error)
          for (const path of this.opened) this.updateFileWatch(path)
        })
      } catch (error) {
        report(error)
      }
    }
    for (const path of this.opened) this.updateFileWatch(path)
    if (this.roots.length && this.cacheDirectory) {
      void this.searchFiles(false, async update => {
        if (update.fileListGeneration !== undefined)
          await this.backend.request('warmFiles', update)
      }).catch(error => {
        if (!this.win.isDestroyed()) console.warn('文件名预索引失败', error)
      })
    }
  }

  list(path: string) {
    const watched = !this.deferRebuild && [...this.folderWatches.keys()].some(folder => within(folder, path))
    return this.backend.request('list', { path, fileListGeneration: watched ? this.fileListRevision : undefined })
  }

  private updateFileWatch(path: string) {
    if ([...this.folderWatches.keys()].some((folder) => within(folder, path))) {
      this.fileWatches.get(path)?.close()
      this.fileWatches.delete(path)
      return
    }
    if (this.fileWatches.has(path)) return
    try {
      const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
        if (this.fileWatches.get(path) === watcher && (!name || name === basename(path)))
          this.change(path, false)
      })
      this.fileWatches.set(path, watcher)
      watcher.on('error', (error) => {
        console.warn('停止监听文件', path, error)
        if (this.fileWatches.get(path) === watcher) {
          watcher.close()
          this.fileWatches.delete(path)
        }
      })
    } catch (error) {
      console.warn('无法监听文件', path, error)
    }
  }

  shutdown() {
    clearTimeout(this.timer)
    clearTimeout(this.deferRebuild)
    for (const watcher of [...this.fileWatches.values(), ...this.folderWatches.values()])
      watcher.close()
    this.fileWatches.clear()
    this.folderWatches.clear()
    this.backend.shutdown()
  }
}
