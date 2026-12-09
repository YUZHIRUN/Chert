<script setup>
import { computed, ref, shallowRef, watch } from 'vue'
import { Expand, ImageOff, Scan } from '@lucide/vue'
import { errorText } from './noticeMessage.js'

const props = defineProps({
  path: String,
  name: String,
  format: String,
  revision: Number,
  missing: Boolean,
  draft: String,
})
const mode = ref('fit')
const image = shallowRef(null)
const dimensions = shallowRef(null)
const loading = ref(false)
const failure = ref('')
const detail = computed(() => {
  const size = image.value?.size
  if (size == null) return ''
  if (size < 1024) return size + ' B'
  const inMiB = size >= 1024 * 1024
  const unit = inMiB ? 1024 * 1024 : 1024
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(size / unit) +
    (inMiB ? ' MiB' : ' KiB')
})
watch(
  () => [props.path, props.revision, props.missing, props.draft],
  async ([path, , missing, draft], _previous, onCleanup) => {
    let current = true
    onCleanup(() => { current = false })
    failure.value = ''
    if (missing && draft == null) {
      loading.value = false
      image.value = null
      dimensions.value = null
      return
    }
    loading.value = !image.value
    try {
      const result = draft == null
        ? await window.chert.imagePreview(path)
        : {
          url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(draft.toWellFormed()),
          size: new TextEncoder().encode(draft).length,
        }
      if (current) {
        if (result.url !== image.value?.url) dimensions.value = null
        image.value = result
      }
    } catch (error) {
      if (current) {
        image.value = null
        dimensions.value = null
        failure.value = errorText(error)
      }
    } finally {
      if (current) loading.value = false
    }
  },
  { immediate: true },
)
function decoded(event) {
  const element = event.currentTarget
  dimensions.value = { width: element.naturalWidth, height: element.naturalHeight }
}
function undecodable() {
  image.value = null
  dimensions.value = null
  failure.value = '无法解码这张图片。文件可能损坏，或内容与扩展名不符。'
}
</script>

<template>
  <section class="image-preview" aria-label="图片预览">
    <div class="image-toolbar">
      <div class="image-details" aria-label="图片信息">
        <strong>{{ format }}</strong>
        <span v-if="dimensions">{{ dimensions.width }} × {{ dimensions.height }} 像素</span>
        <span v-if="detail">{{ detail }}</span>
      </div>
      <div class="image-modes" role="group" aria-label="图片显示比例">
        <button type="button" :aria-pressed="mode === 'fit'" :disabled="!dimensions"
          @click="mode = 'fit'"><Scan :size="15" aria-hidden="true" />适应窗口</button>
        <button type="button" :aria-pressed="mode === 'actual'" :disabled="!dimensions"
          @click="mode = 'actual'"><Expand :size="15" aria-hidden="true" />实际大小</button>
      </div>
    </div>
    <div class="image-scroll" :class="{ 'actual-size': mode === 'actual' }"
      :tabindex="mode === 'actual' ? 0 : undefined">
      <div class="image-stage">
        <p v-if="failure || (missing && draft == null)" class="image-message" role="status">
          <ImageOff :size="22" aria-hidden="true" />
          {{ failure || '图片已从磁盘移除。' }}
        </p>
        <p v-else-if="loading" class="image-message" role="status">正在读取图片…</p>
        <img v-else-if="image" :src="image.url" :alt="name" draggable="false"
          @load="decoded" @error="undecodable" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.image-preview {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--canvas);
}
.image-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  flex: none;
  padding: 6px 12px;
  background: var(--bar);
  border-bottom: 1px solid var(--fine);
}
.image-details,
.image-modes {
  display: flex;
  align-items: center;
  gap: 8px;
}
.image-details {
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.image-details strong { color: var(--title); }
.image-modes {
  gap: 3px;
  padding: 2px;
  border: 1px solid var(--fine);
  border-radius: 7px;
  background: var(--panel);
}
.image-modes button {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 5px;
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
}
.image-modes button:hover:enabled { background: var(--hover); }
.image-modes button[aria-pressed='true'] {
  background: var(--selected);
  color: var(--accent-text);
}
.image-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.image-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding: clamp(8px, 2vw, 28px);
}
.image-stage img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  background: conic-gradient(var(--fine) 25%, transparent 0 50%, var(--fine) 0 75%, transparent 0) 0 0 / 16px 16px;
  box-shadow: 0 0 0 1px var(--fine);
}
.actual-size .image-stage {
  width: max-content;
  height: max-content;
  min-width: 100%;
  min-height: 100%;
}
.actual-size .image-stage img { max-width: none; max-height: none; }
.image-message {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--muted);
}
</style>
