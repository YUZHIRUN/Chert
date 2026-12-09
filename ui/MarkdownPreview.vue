<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import MarkdownIt from 'markdown-it'

const props = defineProps({ document: String, path: String, location: Object })
const emit = defineEmits(['link', 'error'])
const article = ref(null)
const rendered = shallowRef('')
const limit = 1024 * 1024
const oversized = computed(() => props.document.length > limit)
const markdown = new MarkdownIt({ html: false })
const defaultLink = markdown.renderer.rules.link_open
const defaultImage = markdown.renderer.rules.image
markdown.renderer.rules.table_open = (tokens, index, options, _env, renderer) =>
  '<div class="markdown-table-scroll">\n' + renderer.renderToken(tokens, index, options)
markdown.renderer.rules.table_close = (tokens, index, options, _env, renderer) =>
  renderer.renderToken(tokens, index, options) + '</div>\n'
function retainTarget(token, attribute) {
  const index = token.attrIndex(attribute)
  if (index >= 0) token.attrs[index][0] = 'data-markdown-target'
}
markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  retainTarget(tokens[index], 'href')
  tokens[index].attrSet('href', '#')
  return defaultLink
    ? defaultLink(tokens, index, options, env, self)
    : self.renderToken(tokens, index, options)
}
markdown.renderer.rules.image = (tokens, index, options, env, self) => {
  retainTarget(tokens[index], 'src')
  return defaultImage(tokens, index, options, env, self)
}
const slug = (text) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\-\s]/gu, '')
    .replace(/\s+/g, '-')
markdown.core.ruler.push('chert_headings', ({ tokens }) => {
  const used = new Set()
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token.type !== 'heading_open' || !token.map) continue
    const plain = tokens[index + 1]?.children?.map((child) => child.content).join('')
    const base = slug(plain || '') || '标题'
    let key = base
    for (let occurrence = 1; used.has(key); occurrence++) key = base + '-' + occurrence
    used.add(key)
    token.attrSet('data-markdown-anchor', key)
    token.attrSet('data-source-line', String(token.map[0]))
  }
})

let renderTimer
let imageGeneration = 0
let previousPath
let located
function update() {
  clearTimeout(renderTimer)
  if (oversized.value) rendered.value = ''
  else rendered.value = markdown.render(props.document)
}
watch(
  () => props.document,
  () => {
    clearTimeout(renderTimer)
    if (previousPath !== props.path || !rendered.value) {
      previousPath = props.path
      update()
    } else renderTimer = setTimeout(update, 90)
  },
  { immediate: true },
)
watch(
  () => props.path,
  (path) => {
    previousPath = path
    update()
  },
)
function headings() {
  return [...(article.value?.querySelectorAll('[data-source-line]') || [])]
}
function locate() {
  const location = props.location
  if (!location || located === location) return
  const heading = location.anchor
    ? headings().find((node) => node.dataset.markdownAnchor === slug(location.anchor))
    : headings().find((node) => Number(node.dataset.sourceLine) === location.line)
  if (!heading) return
  heading.scrollIntoView({ block: 'start', inline: 'nearest' })
  located = location
}
watch(() => props.location, locate, { flush: 'post' })
watch(
  [rendered, () => props.path, article],
  async () => {
    const generation = ++imageGeneration
    const path = props.path
    await nextTick()
    if (generation !== imageGeneration || !article.value) return
    locate()
    if (!path) return
    const cache = new Map()
    const images = [...article.value.querySelectorAll('img[data-markdown-target]')]
    const loadImage = async (element) => {
      const target = element.dataset.markdownTarget.split(/[?#]/, 1)[0]
      if (!target || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(target)) {
        element.title = '只预览工作区中的图片'
        return
      }
      if (!cache.has(target)) cache.set(target, window.chert.markdownImage(path, target))
      try {
        const image = await cache.get(target)
        if (generation === imageGeneration && element.isConnected) element.src = image
      } catch {
        if (element.isConnected) element.title = '无法读取工作区图片'
      }
    }
    for (let index = 0; generation === imageGeneration && index < images.length; index += 4)
      await Promise.all(images.slice(index, index + 4).map(loadImage))
  },
  { immediate: true, flush: 'post' },
)
function follow(event) {
  const target = event.target.closest('a[data-markdown-target]')?.dataset.markdownTarget
  if (!target) return
  event.preventDefault()
  const separator = target.indexOf('#')
  const link = (separator < 0 ? target : target.slice(0, separator)).split('?')[0]
  try {
    const anchor = separator < 0 ? '' : decodeURIComponent(target.slice(separator + 1))
    if (/^https?:\/\//i.test(target)) emit('link', target, '')
    else if (link) emit('link', link, anchor)
    else if (anchor) {
      const heading = headings().find((node) => node.dataset.markdownAnchor === slug(anchor))
      heading?.scrollIntoView({ block: 'start' })
    }
  } catch {
    emit('error', 'Markdown 链接格式无效。')
  }
}
onBeforeUnmount(() => {
  clearTimeout(renderTimer)
  imageGeneration++
})
</script>

<template>
  <section class="markdown-render" aria-label="Markdown 预览" tabindex="0" @click="follow">
    <p v-if="oversized" class="markdown-empty">此文档超过 1 Mi 字符，仍可在源码区编辑。</p>
    <p v-else-if="!document.trim()" class="markdown-empty">此文档还没有内容。</p>
    <article v-else ref="article" class="markdown-content" v-html="rendered"></article>
  </section>
</template>

<style scoped>
.markdown-render {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  background: var(--canvas);
  color: var(--text);
}
.markdown-render:focus-visible {
  outline: 1px solid var(--primary);
  outline-offset: -1px;
}
.markdown-content,
.markdown-empty {
  max-width: 860px;
  margin: 0 auto;
  padding: 24px clamp(16px, 4vw, 46px) 48px;
  font-size: 14px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.markdown-empty {
  color: var(--muted);
}
.markdown-content :deep(h1),
.markdown-content :deep(h2),
.markdown-content :deep(h3),
.markdown-content :deep(h4),
.markdown-content :deep(h5),
.markdown-content :deep(h6) {
  color: var(--title);
  scroll-margin-top: 20px;
}
.markdown-content :deep(h1) {
  font-size: 26px;
}
.markdown-content :deep(h2) {
  font-size: 21px;
}
.markdown-content :deep(h3) {
  font-size: 17px;
}
.markdown-content :deep(h1),
.markdown-content :deep(h2) {
  padding-bottom: 7px;
  border-bottom: 1px solid var(--fine);
}
.markdown-content :deep(a) {
  color: var(--accent-text);
}
.markdown-content :deep(img) {
  max-width: 100%;
}
.markdown-content :deep(pre),
.markdown-content :deep(code) {
  font-family: var(--editor-font);
  background: var(--panel);
  border-radius: 5px;
}
.markdown-content :deep(pre) {
  padding: 12px 14px;
  overflow: auto;
}
.markdown-content :deep(code) {
  padding: 2px 4px;
}
.markdown-content :deep(pre code) {
  padding: 0;
}
.markdown-content :deep(blockquote) {
  border-inline-start: 3px solid var(--line);
  margin-inline: 0;
  padding-inline-start: 14px;
  color: var(--muted);
}
.markdown-content :deep(.markdown-table-scroll) {
  margin-block: 1em;
  overflow-x: auto;
}
.markdown-content :deep(table) {
  border-collapse: collapse;
  /* Emergency breaks should not shrink the minimum width of a column. */
  overflow-wrap: break-word;
  font-variant-numeric: tabular-nums;
}
.markdown-content :deep(th),
.markdown-content :deep(td) {
  padding: 6px 12px;
  border: 1px solid var(--line);
  vertical-align: top;
}
.markdown-content :deep(th) {
  background: var(--panel);
  color: var(--title);
  text-align: start;
}
.markdown-content :deep(tbody tr:nth-child(even)) {
  background: var(--surface);
}
.markdown-content :deep(hr) {
  border: 0;
  border-top: 1px solid var(--line);
}
</style>
