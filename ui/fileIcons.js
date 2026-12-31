export const fileGlyphAppearance = Symbol('fileGlyphAppearance')

export const fileTypes = [
  ['javascript', 'amber', 'JS', 'js mjs cjs'],
  ['typescript', 'blue', 'TS', 'ts mts cts'],
  ['jsx', 'aqua', 'jsx', 'jsx'],
  ['tsx', 'blue', 'jsx', 'tsx'],
  ['python', 'blue', 'PY', 'py pyw pyi'],
  ['rust', 'copper', 'RS', 'rs'],
  ['c', 'aqua', 'C', 'c'],
  ['cpp', 'blue', 'C++', 'cc cpp cxx'],
  ['header', 'lilac', 'H', 'h hh hpp hxx'],
  ['csharp', 'lilac', 'C#', 'cs csx'],
  ['java', 'copper', 'JV', 'java'],
  ['swift', 'copper', 'SW', 'swift'],
  ['php', 'lilac', 'PH', 'php phtml'],
  ['ruby', 'rose', 'RB', 'rb'],
  ['vue', 'mint', 'V', 'vue'],
  ['html', 'copper', 'markup', 'html htm'],
  ['css', 'lilac', 'hash', 'css scss sass less'],
  ['pdf', 'rose', 'PDF', 'pdf'],
  ['table', 'mint', 'grid', 'csv tsv'],
  ['firmware', 'copper', '01', 'bin hex ihex s19 s28 s37 srec mot s1 s2 s3'],
  ['database', 'amber', 'database', 'sql db sqlite sqlite3'],
  ['xml', 'rose', 'markup', 'xml arxml xsd xsl xslt'],
  ['json', 'amber', 'braces', 'json jsonc json5'],
  ['toml', 'copper', 'sliders', 'toml ini conf cfg env'],
  ['yaml', 'lilac', 'Y', 'yaml yml'],
  ['markdown', 'blue', 'MD', 'md mdown markdown'],
  ['text', 'neutral', 'lines', 'txt log'],
  ['shell', 'mint', 'prompt', 'sh bash zsh cmd bat'],
  ['powershell', 'blue', 'prompt', 'ps1 psm1 psd1'],
  ['image', 'rose', 'image', 'png jpeg jpg gif webp svg ico bmp avif'],
  ['archive', 'amber', 'archive', 'zip gz tar bz2 xz rar 7z'],
  ['lock', 'neutral', 'lock', 'lock'],
]

const badges = new Map(
  fileTypes.flatMap(([kind, tone, mark, extensions]) => {
    const badge = { kind, tone, mark }
    return extensions.split(' ').map((extension) => [extension, badge])
  }),
)
const names = new Map([
  ['.gitignore', { kind: 'git', tone: 'copper', mark: 'branch' }],
  ['.gitattributes', { kind: 'git', tone: 'copper', mark: 'branch' }],
  ['.gitmodules', { kind: 'git', tone: 'copper', mark: 'branch' }],
  ['.dockerignore', { kind: 'docker', tone: 'aqua', mark: 'box' }],
  ['dockerfile', { kind: 'docker', tone: 'aqua', mark: 'box' }],
  ['makefile', { kind: 'make', tone: 'mint', mark: 'prompt' }],
  ['cmakelists.txt', { kind: 'cmake', tone: 'mint', mark: 'C' }],
  ['cmakepresets.json', { kind: 'cmake', tone: 'mint', mark: 'C' }],
  ['cargo.lock', badges.get('lock')],
  ['package-lock.json', badges.get('lock')],
  ['readme', badges.get('md')],
])
const documentBadge = { kind: 'document', tone: 'neutral', mark: 'lines' }

export function fileBadge(path) {
  const name = path.split(/[\\/]/).pop().toLowerCase()
  const extension = name.includes('.') ? name.split('.').pop() : ''
  return names.get(name) ?? badges.get(extension) ?? documentBadge
}
