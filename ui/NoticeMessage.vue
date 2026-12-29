<script setup>
import { ref } from 'vue'
import { ChevronRight, CircleAlert, Info, TriangleAlert } from '@lucide/vue'

const props = defineProps({ notice: { type: Object, required: true } })
const copied = ref('')
const icons = { warning: TriangleAlert, info: Info }

async function copyDetails() {
  try {
    await navigator.clipboard.writeText(props.notice.detail)
    copied.value = '已复制'
  } catch {
    copied.value = '复制失败，可选中详情手动复制。'
  }
}
</script>

<template>
  <div class="notice-message" :data-tone="notice.tone || 'error'">
    <component :is="icons[notice.tone] || CircleAlert" class="notice-icon" :size="17" aria-hidden="true" />
    <div class="notice-copy">
      <div :role="notice.tone === 'info' ? 'status' : 'alert'">
        <strong>{{ notice.title }}</strong>
        <p v-if="notice.description">{{ notice.description }}</p>
      </div>
      <div v-if="notice.actions" class="notice-detail-actions">
        <button v-for="action in notice.actions" :key="action.label" type="button" @click="action.run()">{{ action.label }}</button>
      </div>
      <details v-if="notice.detail" class="notice-details">
        <summary class="mica-disclosure">
          <ChevronRight :size="14" aria-hidden="true" />技术详情
        </summary>
        <pre>{{ notice.detail }}</pre>
        <div class="notice-detail-actions">
          <button type="button" @click="copyDetails">复制详情</button>
          <small v-if="copied" role="status">{{ copied }}</small>
        </div>
      </details>
    </div>
  </div>
</template>

<style scoped>
.notice-message { display: grid; grid-template-columns: 17px minmax(0, 1fr); align-items: start; gap: 8px; min-width: 0; }
.notice-message[data-tone='error'] { --notice-ink: #9e3549; }
.notice-message[data-tone='warning'] { --notice-ink: #815a19; }
.notice-message[data-tone='info'] { --notice-ink: var(--accent-text); }
:global([data-theme='dark'] .notice-message[data-tone='error']) { --notice-ink: #f494a4; }
:global([data-theme='dark'] .notice-message[data-tone='warning']) { --notice-ink: #ecc37a; }
.notice-icon { margin-top: 1px; color: var(--notice-ink); }
.notice-copy { min-width: 0; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.notice-copy strong { color: var(--title); font-size: 13px; font-weight: 650; }
.notice-copy p { margin: 3px 0 0; color: var(--muted); }
.notice-details { margin-top: 5px; }
.notice-details summary { width: fit-content; cursor: pointer; color: var(--accent-text); }
.notice-details summary:focus-visible, .notice-detail-actions button:focus-visible {
  outline: 2px solid var(--primary); outline-offset: 2px; border-radius: 3px;
}
.notice-details pre {
  max-height: 136px;
  overflow: auto;
  margin: 6px 0;
  padding: 7px 8px;
  border: 1px solid var(--fine);
  border-radius: 6px;
  background: var(--panel);
  color: var(--text);
  font: 11px/1.5 var(--editor-font);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
.notice-detail-actions { margin-top: 6px; display: flex; align-items: center; gap: 6px; color: var(--muted); }
.notice-detail-actions button { padding: 3px 5px; border-radius: 4px; color: var(--accent-text); }
.notice-detail-actions button:hover { background: var(--panel); }
.notice-detail-actions button:first-child { background: color-mix(in srgb, var(--primary) 10%, transparent); }
</style>
