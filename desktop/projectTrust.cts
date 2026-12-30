import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const key = (folder: string) => process.platform === 'win32' ? resolve(folder).toLowerCase() : resolve(folder)

export class ProjectTrust {
  private readonly file: string
  private decisions = new Map<string, boolean>()

  constructor(profile: string) {
    this.file = join(profile, 'project-trust.json')
    try {
      const entries: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      if (!Array.isArray(entries) || entries.some(entry => !Array.isArray(entry) || entry.length !== 2 ||
          typeof entry[0] !== 'string' || !isAbsolute(entry[0]) || typeof entry[1] !== 'boolean'))
        throw Error('工程信任记录格式无效。')
      this.decisions = new Map(entries.map(([folder, trusted]) => [key(folder), trusted]))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.warn('读取工程信任记录失败，按未信任处理。', error)
    }
  }

  // The file service canonicalizes each root. Never inherit trust from a parent or a recent entry.
  get(root: string) {
    return this.decisions.get(key(root))
  }

  permitsStandalone(path: string) {
    let folder = dirname(path)
    while (true) {
      const decision = this.get(folder)
      if (decision !== undefined) return decision
      const parent = dirname(folder)
      if (folder === parent) return true
      folder = parent
    }
  }

  list(roots: string[]) {
    return Object.fromEntries(roots.map(root => [root, this.get(root) ?? null]))
  }

  set(root: string, trusted: boolean) {
    const decisions = new Map(this.decisions).set(key(root), trusted)
    const temp = this.file + '.' + randomUUID()
    try {
      writeFileSync(temp, JSON.stringify([...decisions]), { flag: 'wx', mode: 0o600 })
      renameSync(temp, this.file)
      this.decisions = decisions
    } catch (error) {
      try { rmSync(temp, { force: true }) }
      catch (cleanup) { console.warn('清理工程信任临时文件失败。', cleanup) }
      throw Error('保存工程信任设置失败。' + String(error))
    }
  }
}
