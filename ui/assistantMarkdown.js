import MarkdownIt from 'markdown-it'

const parser = new MarkdownIt({ html:false, linkify:false, breaks:true, maxNesting:16 })
  .disable('autolink')
// File URLs are rendered only as workspace buttons. No link produces a browser href.
const validate = parser.validateLink
parser.validateLink = url => /^file:\/\/\//i.test(url) || validate(url)
const escape = parser.utils.escapeHtml
const extension = '(?:[ch](?:pp|xx|c|h)?|inl|cu|cs|csproj|sln|java|pyi?|rs|go|kt|swift|rb|ts[x]?|[mc]?js[x]?|vue|svelte|css|scss|less|html?|xml|arxml|toml|ya?ml|jsonc?|mdx?|txt|rst|log|csv|tsv|pdf|bin|i?hex|s(?:19|28|37|rec|[123])|mot|sql|sh|ps1|bat|cmd|ino|ew[pw]|cmake|ini|cfg|conf|lock|svg|png|jpe?g|webp|gif|avif|bmp|ico)'
const pathPattern = '(?:(?:[a-z]:)?[\\\\/])?(?:[\\p{L}\\p{N}_.@+-]+[\\\\/])*[\\p{L}\\p{N}_@+-][\\p{L}\\p{N}_.@+-]*\\.' + extension
const position = '(?:(?:#L|:)(\\d{1,9})(?:(?:C|:)(\\d{1,9}))?(?:-L?\\d+)?)?'
const linkPattern = new RegExp('(?<![\\p{L}\\p{N}_./:%\\\\-])(' + pathPattern + position + ')(?![\\w/\\\\-]|\\.\\w)', 'giu')
const suffix = new RegExp('^(.*?)' + position + '$','i')
const validName = new RegExp('(?:\\.' + extension + '|^(?:makefile|dockerfile|cargo\\.lock))$', 'i')

export function fileTarget(value, root, explicit = false) {
  if (!root || !value || value.length > 1500) return
  try { value = decodeURIComponent(value) } catch { return }
  const match = value.replaceAll('\\','/').replace(/^file:\/\/(?=\/)/i,'').replace(/^\/(?=[A-Za-z]:\/)/,'').match(suffix)
  if (!match) return
  let [,path,line,column] = match
  const base = root.replaceAll('\\','/').replace(/\/+$/,'') + '/'
  const normalize = text => /^[a-z]:/i.test(base) ? text.toLowerCase() : text
  // In code spans a space can separate a program from its arguments. Only an
  // explicit link or an anchored path makes a name containing spaces unambiguous.
  if (normalize(path).startsWith(normalize(base))) path = path.slice(base.length)
  else if (!explicit && !path.startsWith('./') && /\s/.test(path)) return
  path = path.replace(/^\.\//,'')
  if (!validName.test(path) || /[\0-\x1f:*?"<>|#]/.test(path) || (!explicit && /[;&$=\x60]/.test(path)) ||
      path.split('/').some(part => !part || part === '.' || part === '..' || /^\.git$/i.test(part) || /[ .]$/.test(part))) return
  return {path, line:Number(line)||0, column:Number(column)||1}
}

function opening(target) {
  const {path,line,column} = target
  const title = escape(path + (line ? ':' + line + (column > 1 ? ':' + column : '') : ''))
  return '<button type="button" class="source-link" data-path="' + escape(path) + '" data-line="' + line +
    '" data-column="' + column + '" title="' + title + '">'
}

function codeLink(target) {
  const {path,line,column} = target
  const label = path + (line ? ':' + line + (column > 1 ? ':' + column : '') : '')
  return opening(target) + escape(label) + '</button>'
}

parser.renderer.rules.image = (tokens,index,options,env) => {
  const token = tokens[index]
  const source = token.attrGet('src')
  const label = token.content.trim().slice(0,160)
  const path = fileTarget(source,env.root,true)?.path
  if (env.link === 'button') return escape(label || '图片')
  if (path && /\.(?:svg|avif|bmp|ico)$/i.test(path)) return codeLink({path,line:0,column:1})
  const image = { name:label || path?.split('/').at(-1) || '图片' }
  if (path && /\.(?:png|jpe?g|webp|gif)$/i.test(path)) image.path = path
  else if (source?.length <= 4096 && /^https:\/\//i.test(source) && URL.canParse(source)) {
    const url = new URL(source)
    if (!url.username && !url.password && !url.port) {
      image.url = url.href
      image.host = url.hostname
    }
  }
  if (!image.path && !image.url) return escape(image.name) + '（图片不可用）'
  if (!env.images || env.images.length >= 16)
    return image.path ? codeLink({path:image.path,line:0,column:1}) : escape(image.name)
  return '<span data-picture="' + (env.images.push(image) - 1) + '"></span>'
}

const inlineCode = parser.renderer.rules.code_inline
parser.renderer.rules.code_inline = (tokens, index, options, env, self) => {
  const target = !env.link && fileTarget(tokens[index].content,env.root)
  return target ? codeLink(target) : inlineCode(tokens,index,options,env,self)
}
parser.renderer.rules.link_open = (tokens,index,options,env) => {
  const imageOnly = tokens[index + 1]?.type === 'image' && tokens[index + 2]?.type === 'link_close'
  const target = !imageOnly && fileTarget(tokens[index].attrGet('href'),env.root,true)
  env.link = target ? 'button' : 'span'
  return target ? opening(target) : '<span>'
}
parser.renderer.rules.link_close = (_,index,options,env) => {
  const tag = env.link
  env.link = ''
  return tag === 'button' ? '</button>' : '</span>'
}
parser.renderer.rules.text = (tokens,index,options,env) => {
  const text = tokens[index].content
  if (env.link || !text.includes('.')) return escape(text)
  let result = '', offset = 0
  for (const match of text.matchAll(linkPattern)) {
    const target = fileTarget(match[0],env.root)
    if (!target) continue
    result += escape(text.slice(offset,match.index)) + codeLink(target)
    offset = match.index + match[0].length
  }
  return result + escape(text.slice(offset))
}

export function renderMessage(text, root, images) {
  return parser.render(text,{root,images})
}
