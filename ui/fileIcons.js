import { Braces, FileCode2, FileText, FileType2 } from '@lucide/vue'

const groups = [
  [/\.(?:ts|tsx|js|jsx|vue|html|css|rs|py|java|c|h|cpp|hpp|cs|go|sh)$/i, 'code'],
  [/\.(?:json|toml|xml|ya?ml|ini|conf|lock)$/i, 'config'],
  [/\.(?:md|markdown|txt|log|csv)$/i, 'text'],
]
const icons = { code: FileCode2, config: Braces, text: FileType2, other: FileText }

export function fileKind(name) {
  return groups.find(([pattern]) => pattern.test(name))?.[1] || 'other'
}
export function fileIcon(name, palette) {
  return palette === 'mono' ? FileText : icons[fileKind(name)]
}
