<script setup>
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { TextLayer } from 'pdfjs-dist'
import { searchText } from './pdfDocument.js'

const props = defineProps({ pdf: Object, number: Number, scale: Number, hit: Object })
const emit = defineEmits(['size', 'destination', 'located'])
const paper = ref(), canvas = ref(), text = ref()
const error = ref(''), ready = ref(false)
const links = shallowRef([]), highlights = shallowRef([])
let generation = 0, painting, layer, page, delay

function cancel() {
  generation++
  clearTimeout(delay)
  painting?.cancel()
  layer?.cancel()
  painting = layer = null
  ready.value = false
  highlights.value = links.value = []
}

function mark() {
  highlights.value = []
  if (!props.hit || !ready.value || !layer) return
  const { offset, length } = props.hit
  const range = new Range()
  let position = 0
  for (const span of layer.textDivs) {
    const node = span.firstChild
    if (!node || node.nodeType !== Node.TEXT_NODE || !span.isConnected) continue
    const content = node.data
    const next = position + searchText(content).length
    if (next <= offset) {
      position = next
      continue
    }
    for (let index = 0; index < content.length; index++) {
      if (/\s/u.test(content[index])) continue
      if (position === offset) range.setStart(node, index)
      position += content[index].toLowerCase().length
      if (position >= offset + length) {
        range.setEnd(node, index + 1)
        const origin = paper.value.getBoundingClientRect()
        const rects = Array.from(range.getClientRects()).filter(rect => rect.width && rect.height)
        highlights.value = rects.map(rect => ({
          left: rect.left - origin.left + 'px', top: rect.top - origin.top + 'px',
          width: rect.width + 'px', height: rect.height + 'px',
        }))
        if (rects.length) emit('located', props.hit, rects[0])
        return
      }
    }
  }
}

async function paint(token) {
  error.value = ''
  try {
    const current = await props.pdf.getPage(props.number)
    if (generation !== token) return
    page = current
    emit('size', props.number, current.getViewport({ scale: 1 }))
    const viewport = current.getViewport({ scale: props.scale })
    const { width, height } = viewport
    const density = Math.min(window.devicePixelRatio, Math.sqrt(6_000_000 / (width * height)), 8192 / Math.max(width, height))
    const surface = canvas.value
    surface.width = Math.max(1, Math.round(width * density))
    surface.height = Math.max(1, Math.round(height * density))
    painting = current.render({ canvas: surface, viewport,
      transform: [surface.width / width, 0, 0, surface.height / height, 0, 0] })
    await painting.promise
    if (generation !== token) return
    painting = null
    ready.value = true
    text.value.replaceChildren()
    layer = new TextLayer({ container: text.value, textContentSource: current.streamTextContent(), viewport })
    await layer.render()
    if (generation !== token) return
    mark()
    const annotations = await current.getAnnotations({ intent: 'display' })
    if (generation !== token) return
    links.value = annotations.filter(item => item.subtype === 'Link' && item.dest && item.rect).map(item => {
      const [left, bottom, right, top] = item.rect
      const [x1, y1] = viewport.convertToViewportPoint(left, bottom)
      const [x2, y2] = viewport.convertToViewportPoint(right, top)
      return { dest: item.dest, style: {
        left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px',
        width: Math.abs(x1 - x2) + 'px', height: Math.abs(y1 - y2) + 'px',
      } }
    })
  } catch (reason) {
    if (generation !== token) return
    if (ready.value) console.warn('PDF 文本或链接不可用', reason)
    else error.value = '第 ' + props.number + ' 页无法显示'
  }
}
watch(() => props.hit, mark, { flush: 'post' })
watch(() => [props.pdf, props.scale], (_, previous) => {
  cancel()
  const token = generation
  delay = setTimeout(() => paint(token), previous ? 75 : 0)
}, { immediate: true })
onBeforeUnmount(() => {
  cancel()
  page?.cleanup()
  if (canvas.value) canvas.value.width = canvas.value.height = 0
})
</script>

<template>
  <div ref="paper" class="pdf-paper" :aria-label="'第 ' + number + ' 页'" role="region" :aria-busy="!ready && !error">
    <canvas ref="canvas" aria-hidden="true"></canvas>
    <div ref="text" class="pdf-text" :class="{ hidden: !ready }"></div>
    <div v-for="(item, index) in highlights" :key="index" class="pdf-mark" :style="item"></div>
    <button v-for="(link, index) in links" :key="index" type="button" class="pdf-link" :style="link.style"
      aria-label="跳转到文档中的链接" title="文档内跳转" @click="emit('destination', link.dest)"></button>
    <div v-if="error" class="pdf-page-error" role="alert">{{ error }}</div>
  </div>
</template>

<style scoped>
.pdf-paper {
  position: absolute;
  inset-inline: 0;
  margin: auto;
  background: white;
  color-scheme: light;
  box-shadow: 0 0 0 1px var(--fine), 0 2px 7px #0002;
  overflow: hidden;
}
canvas { display: block; width: 100%; height: 100%; }
.pdf-page-error { position: absolute; inset: 0; display: grid; place-items: center; color: #51545a; }
.pdf-mark { position: absolute; pointer-events: none; background: #ffc431aa; mix-blend-mode: multiply; border-radius: 2px; }
.pdf-link { position: absolute; border: none; padding: 0; background: transparent; cursor: pointer; }
.pdf-link:is(:hover,:focus-visible) { background: #1284dd20; box-shadow: inset 0 -1px var(--primary); }
.pdf-text {
  position: absolute;
  inset: 0;
  line-height: 1;
  text-align: initial;
  letter-spacing: normal;
  word-spacing: normal;
  text-size-adjust: none;
  transform-origin: 0 0;
  --scale-round-x: 1px;
  --scale-round-y: 1px;
  --min-font-size: 1;
}
.pdf-text.hidden { visibility: hidden; }
.pdf-text[data-main-rotation="90"] { transform: rotate(90deg) translateY(-100%); }
.pdf-text[data-main-rotation="180"] { transform: rotate(180deg) translate(-100%, -100%); }
.pdf-text[data-main-rotation="270"] { transform: rotate(270deg) translateX(-100%); }
.pdf-text :deep(:is(span,br)) {
  position: absolute;
  color: transparent;
  white-space: pre;
  cursor: text;
  transform-origin: 0 0;
  user-select: text;
  font-weight: normal;
  font-size: calc(var(--total-scale-factor) * var(--min-font-size) * var(--font-height, 0px));
  transform: rotate(var(--rotate, 0deg)) scaleX(var(--scale-x, 1)) scale(calc(1 / var(--min-font-size)));
}
.pdf-text :deep(span::selection) { background: #228ae458; color: transparent; }
</style>
