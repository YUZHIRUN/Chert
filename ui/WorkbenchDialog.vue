<script setup>
import { nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { errorText } from './noticeMessage.js'
import { ChevronRight, CircleAlert, Folder, ShieldCheck, ShieldAlert, Trash2, TriangleAlert, X } from '@lucide/vue'

const dialog = ref(null)
const safeAction = ref(null)
const active = shallowRef(null)
const queue = []
let opener

function present() {
  if (active.value || !queue.length) return
  active.value = queue.shift()
  opener = document.activeElement
  nextTick(() => {
    if (!dialog.value || !active.value) return
    dialog.value.showModal()
    safeAction.value.focus()
  })
}

function show(request) {
  return new Promise((resolve) => {
    queue.push({ request, resolve })
    present()
  })
}

function finish(confirmed = false) {
  if (!active.value) return
  const { resolve } = active.value
  dialog.value.close()
  if (opener?.isConnected) opener.focus()
  active.value = null
  resolve(confirmed)
  nextTick(present)
}

onBeforeUnmount(() => {
  active.value?.resolve(false)
  for (const { resolve } of queue) resolve(false)
})
defineExpose({ show })
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="workbench-dialog"
      :class="{ 'trust-dialog': active?.request.icon === 'trust' }"
      role="alertdialog"
      aria-labelledby="workbench-dialog-title"
      aria-describedby="workbench-dialog-detail"
      @cancel.prevent="finish()"
    >
      <template v-if="active">
        <div class="dialog-body">
          <span v-if="active.request.icon === 'trust'" class="dialog-symbol" aria-hidden="true">
            <ShieldCheck v-if="active.request.primary" :size="21"/>
            <ShieldAlert v-else :size="21"/>
          </span>
          <span v-else class="dialog-symbol" aria-hidden="true">
            <Trash2 v-if="active.request.icon === 'trash'" :size="20" />
            <TriangleAlert v-else-if="active.request.confirmLabel" :size="20" />
            <CircleAlert v-else :size="20" />
          </span>
          <div class="dialog-text">
            <h2 id="workbench-dialog-title">{{ active.request.title }}</h2>
            <div v-if="active.request.project" class="trust-folder">
              <Folder :size="17" aria-hidden="true"/>
              <div><strong>{{ active.request.project.split(/[\\/]/).pop() || active.request.project }}</strong>
                <bdi>{{ active.request.project }}</bdi></div>
            </div>
            <p id="workbench-dialog-detail">{{ active.request.detail }}</p>
            <details v-if="active.request.technicalDetail" class="technical-detail">
              <summary class="mica-disclosure">
                <ChevronRight :size="14" aria-hidden="true" />技术详情
              </summary>
              <pre>{{ errorText(active.request.technicalDetail) }}</pre>
            </details>
          </div>
          <button class="dialog-close" type="button" aria-label="关闭提示" @click="finish()">
            <X :size="16" aria-hidden="true" />
          </button>
        </div>
        <div class="dialog-actions">
          <button
            ref="safeAction"
            type="button"
            :class="active.request.confirmLabel ? 'outline' : 'primary'"
            autofocus
            @click="finish()"
          >
            {{ active.request.cancelLabel || '关闭' }}
          </button>
          <button
            v-if="active.request.confirmLabel"
            :class="active.request.primary ? 'primary' : 'danger-action'"
            type="button"
            @click="finish(true)"
          >
            {{ active.request.confirmLabel }}
          </button>
        </div>
      </template>
    </dialog>
  </Teleport>
</template>

<style scoped>
.workbench-dialog {
  --warning-text: #8e4d08;
  --warning-surface: #f9edda;
  --danger-text: #a5292c;
  --danger-surface: #fae9ea;
  --danger-hover: #f7d7d9;
  --danger-rim: #a5292c36;
  width: min(440px, calc(100vw - 40px));
  max-height: calc(100vh - 40px);
  padding: 0;
  color: var(--text);
  background: var(--popup-bg);
  border: 1px solid var(--popup-border);
  border-radius: 14px;
  box-shadow: var(--popup-shadow);
}
:root[data-theme='dark'] .workbench-dialog {
  --warning-text: #f4c17b;
  --warning-surface: #c7852926;
  --danger-text: #ffc0c0;
  --danger-surface: #ab3e4426;
  --danger-hover: #ab3e4442;
  --danger-rim: #ff8e8e52;
}
.trust-dialog {
  width: min(432px, calc(100vw - 32px));
  background: color-mix(in srgb, var(--popup-bg) 95%, transparent);
  backdrop-filter: blur(24px);
}
.trust-dialog::backdrop { backdrop-filter: blur(3px); }
.trust-dialog .dialog-body {
  align-items: center;
  grid-template-columns: 34px minmax(0, 1fr);
  gap: 14px 11px;
  padding: 20px 22px 18px;
}
.trust-dialog .dialog-symbol {
  width: 34px;
  height: 34px;
  color: var(--accent-text);
  background: var(--selected);
}
.trust-dialog .dialog-text { display: contents; }
.trust-dialog .dialog-text h2 { padding-right: 24px; font-size: 17px; }
.trust-dialog .dialog-text p { grid-column: 1 / -1; margin: 0; line-height: 1.7; }
.trust-folder {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 11px 13px;
  background: var(--canvas);
  border: 1px solid var(--fine);
  border-radius: 9px;
  color: var(--muted);
}
.trust-folder > div { min-width: 0; overflow-wrap: anywhere; }
.trust-folder strong { display: block; font-weight: 600; color: var(--title); }
.trust-folder bdi { display: block; margin-top: 3px; font-size: 12px; overflow-wrap: anywhere; }
.trust-dialog .dialog-actions { padding: 13px 22px; gap: 10px; background: var(--bar); }
.trust-dialog .dialog-actions button { min-width: 90px; }
@media (max-width: 340px) {
  .trust-dialog .dialog-actions button { flex: 1; min-width: 0; padding-inline: 6px; }
}
.workbench-dialog::backdrop {
  background: rgb(6 18 31 / 30%);
}
.dialog-body {
  position: relative;
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr);
  align-items: start;
  gap: 14px;
  padding: 24px 44px 23px 22px;
}
.dialog-symbol {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 9px;
  color: var(--warning-text);
  background: var(--warning-surface);
}
.dialog-text {
  min-width: 0;
  padding-block: 1px;
  overflow-wrap: anywhere;
}
.dialog-text h2 {
  margin: 0;
  color: var(--title);
  font-size: 16px;
  font-weight: 650;
}
.dialog-text p {
  white-space: pre-line;
  overflow-wrap: anywhere;
  margin: 5px 0 0;
  color: var(--muted);
}
.dialog-text .technical-detail { margin-top: 7px; }
.dialog-text .technical-detail summary { color: var(--accent-text); cursor: pointer; }
.dialog-text .technical-detail pre {
  max-height: 26vh;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 7px 8px;
  border: 1px solid var(--fine);
  border-radius: 6px;
  color: var(--text);
  font: 11px/1.5 var(--editor-font);
}
.dialog-close {
  position: absolute;
  top: 10px;
  right: 10px;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 6px;
  color: var(--muted);
}
.dialog-close:hover {
  color: var(--accent-text);
  background: var(--hover);
}
.dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--fine);
  background: var(--panel);
}
.dialog-actions button {
  min-width: 84px;
  height: 34px;
  padding: 0 14px;
  border-radius: 7px;
}
.dialog-actions .outline:hover {
  color: var(--accent-text);
  background: var(--hover);
}
.danger-action {
  color: var(--danger-text);
  background: var(--danger-surface);
  border: 1px solid var(--danger-rim);
  font-weight: 600;
}
.danger-action:hover {
  background: var(--danger-hover);
}
</style>
