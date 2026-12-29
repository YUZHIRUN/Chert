import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import { pathKey } from './workspacePaths.js'

export const DEFAULT_CHAT_FONT_SIZE = 14

export function fontWheel(size, minimum, maximum) {
  let distance = 0
  let last = 0
  return event => {
    if (!event.ctrlKey || !event.deltaY || event.altKey || event.metaKey) return
    event.preventDefault()
    event.stopPropagation()
    if (event.timeStamp - last > 180 || distance * event.deltaY < 0) distance = 0
    last = event.timeStamp
    distance += event.deltaMode ? 40 * Math.sign(event.deltaY) : event.deltaY
    if (Math.abs(distance) < 35) return
    size.value = Math.max(minimum, Math.min(maximum, size.value - Math.sign(distance)))
    distance = 0
  }
}

export const interfaceFonts = {
  default: { label: 'Chert 默认' },
  system: { label: '系统界面字体', family: "system-ui, 'Microsoft YaHei UI', sans-serif" },
  yahei: {
    label: '微软雅黑',
    family: "'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif",
  },
}
export const editorFonts = {
  default: { label: 'JetBrains Mono' },
  consolas: { label: 'Consolas', family: "Consolas, 'Liberation Mono', monospace" },
  system: { label: '系统等宽字体', family: 'ui-monospace, monospace' },
}
export const iconThemes = { color: { label: '类型彩色' }, mono: { label: '单色线框' } }
export const panelSides = { left: { label: '左侧' }, right: { label: '右侧' } }

export function useStoredChoice(key, choices) {
  const stored = localStorage.getItem(key)
  const choice = ref(Object.hasOwn(choices, stored) ? stored : Object.keys(choices)[0])
  watch(choice, (value) => localStorage.setItem(key, value))
  return choice
}

export function useProjectCompileDatabases() {
  const storageKey = 'chert.cppCompileDatabases'
  function read() {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) || '{}')
      return Object.fromEntries(Object.entries(value).filter(([, entry]) =>
        entry && (entry.selected === null || typeof entry.selected === 'string') &&
        (entry.iarTarget === undefined || typeof entry.iarTarget === 'string') &&
        Array.isArray(entry.known) && entry.known.every((path) => typeof path === 'string'),
      ))
    } catch {
      return {}
    }
  }
  const projects = shallowRef(read())
  function select(root, file) {
    const key = pathKey(root)
    const saved = read()
    const previous = saved[key]?.known || []
    saved[key] = {
      ...saved[key],
      selected: file ?? null,
      known: file ? [file, ...previous.filter((path) => pathKey(path) !== pathKey(file))] : previous,
    }
    localStorage.setItem(storageKey, JSON.stringify(saved))
    projects.value = saved
  }
  function selectIar(root, iarTarget) {
    const key = pathKey(root)
    const saved = read()
    saved[key] = { ...saved[key], selected: null, known: saved[key]?.known ?? [], iarTarget }
    localStorage.setItem(storageKey, JSON.stringify(saved))
    projects.value = saved
  }
  const synchronize = (event) => {
    if (event.key === storageKey || event.key === null) projects.value = read()
  }
  window.addEventListener('storage', synchronize)
  onScopeDispose(() => window.removeEventListener('storage', synchronize))
  return { projects, select, selectIar }
}
