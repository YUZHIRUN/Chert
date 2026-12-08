import { ref, watch } from 'vue'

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
