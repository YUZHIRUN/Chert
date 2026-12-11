export const defaultIndentation = { tabs: false, width: 2 }

export function detectIndentation(text) {
  const samples = Array(9).fill(0)
  const lines = text.slice(0, 64 * 1024).split('\n', 400)
  let previous = 0, tabs = 0, spaces = 0
  for (const line of lines) {
    const prefix = /^[\t ]*/.exec(line)[0]
    const content = line.slice(prefix.length)
    if (!content || /^(?:\/\/|\/\*|\*[\s/])/.test(content)) continue
    if (prefix.startsWith('\t')) {
      tabs++
      previous = 0
      continue
    }
    const width = prefix.length
    if (width) spaces++
    const delta = width - previous
    if (delta >= 2 && delta <= 8) samples[delta]++
    previous = width
  }
  if (tabs && tabs >= spaces) return { tabs: true, width: 4 }
  let preferred = 0
  for (let width = 2; width <= 8; width++) {
    if (samples[width] > samples[preferred]) preferred = width
  }
  return preferred ? { tabs: false, width: preferred } : null
}

export const indentationLabel = ({ width, tabs }) => (tabs ? '制表符' : '空格') + ' · ' + width

export function readIndentationOverrides() {
  try {
    return new Map(JSON.parse(localStorage.getItem('chert.fileIndentation') || '[]')
      .filter(([path, setting]) => typeof path === 'string' && typeof setting?.tabs === 'boolean' &&
        Number.isInteger(setting.width) && setting.width >= 1 && setting.width <= 8))
  } catch {
    return new Map()
  }
}
