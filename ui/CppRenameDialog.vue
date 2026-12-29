<script setup>
import { nextTick, ref, watch } from 'vue'
import { ChevronRight, FileCode, X } from '@lucide/vue'
import { errorText } from './noticeMessage.js'

const props = defineProps({ request: Object })
const emit = defineEmits(['close', 'return-focus'])
const dialog = ref(null)
const field = ref(null)
const name = ref('')
const preview = ref(null)
const message = ref('')
const busy = ref(false)

watch(() => props.request, async (request) => {
  if (!request) return
  name.value = request.name
  preview.value = null
  message.value = ''
  await nextTick()
  if (!dialog.value.open) dialog.value.showModal()
  field.value.focus()
  field.value.select()
})

function close() {
  if (busy.value) return
  dialog.value.close()
  emit('close')
  emit('return-focus')
}

async function submit() {
  if (busy.value || !props.request) return
  busy.value = true
  message.value = ''
  try {
    if (preview.value) {
      await props.request.apply(preview.value)
      busy.value = false
      close()
    } else {
      preview.value = await props.request.preview(name.value.trim())
    }
  } catch (error) {
    message.value = errorText(error)
  } finally {
    busy.value = false
  }
}

function editName() {
  preview.value = null
  message.value = ''
  nextTick(() => {
    field.value?.focus()
    field.value?.select()
  })
}
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="cpp-rename" aria-labelledby="cpp-rename-title" @cancel.prevent="close">
      <form v-if="request" @submit.prevent="submit">
        <header>
          <div>
            <h2 id="cpp-rename-title">重命名符号</h2>
            <p><code>{{ request.name }}</code><template v-if="preview"> → <code>{{ preview.name }}</code></template></p>
          </div>
          <button class="icon-button" type="button" aria-label="关闭重命名" :disabled="busy" @click="close"><X :size="16" /></button>
        </header>
        <div class="rename-body">
          <label v-if="!preview" class="rename-field">
            新名称
            <input ref="field" v-model="name" required :disabled="busy" spellcheck="false" autocomplete="off" />
          </label>
          <template v-else>
            <p class="rename-summary">{{ preview.files.length }} 个文件，{{ preview.count }} 处修改 · 应用后需保存</p>
            <div class="rename-files">
              <details v-for="(file, index) in preview.files" :key="file.path" :open="index === 0 || undefined">
                <summary class="mica-disclosure">
                  <ChevronRight :size="14" aria-hidden="true" /><FileCode :size="14" />
                  <span :title="file.label">{{ file.label }}</span><span>{{ file.changes.length }}</span>
                </summary>
                <div v-for="(change, occurrence) in file.changes" :key="occurrence" class="rename-line">
                  <span>{{ change.line }}</span>
                  <code :title="change.context">{{ change.leading }}<del>{{ change.before }}</del><ins>{{ change.insert }}</ins>{{ change.trailing }}</code>
                </div>
              </details>
            </div>
          </template>
          <p v-if="message" class="rename-error" role="alert">{{ message }}</p>
        </div>
        <footer>
          <button v-if="preview" type="button" class="outline rename-back" :disabled="busy" @click="editName">返回修改</button>
          <button type="button" class="outline" :disabled="busy" @click="close">取消</button>
          <button type="submit" class="primary" :disabled="busy || !name.trim() || name.trim() === request.name">
            {{ busy ? '处理中…' : preview ? '应用重命名' : '预览修改' }}
          </button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.cpp-rename {
  width: min(600px, calc(100vw - 48px));
  max-height: calc(100vh - 48px);
  padding: 0;
  color: var(--text);
  background: var(--popup-bg);
  border: 1px solid var(--popup-border);
  border-radius: 14px;
  box-shadow: var(--popup-shadow);
}
.cpp-rename::backdrop { background: rgb(14 28 43 / 24%); }
header, footer { display: flex; gap: 10px; padding: 16px 20px; }
header { justify-content: space-between; align-items: flex-start; border-bottom: 1px solid var(--popup-border); }
h2 { margin: 0 0 5px; font-size: 16px; }
p { margin: 0; }
code { font-family: var(--editor-font); }
header p, .rename-summary { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.rename-body { padding: 16px 20px; }
.rename-field { display: grid; gap: 8px; font-size: 13px; }
.rename-field input { width: 100%; box-sizing: border-box; padding: 8px 10px; }
.rename-files { display: grid; gap: 6px; margin-top: 12px; max-height: min(42vh, 360px); overflow: auto; }
details { min-width: 0; border: 1px solid var(--popup-border); border-radius: 7px; }
summary { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 7px 9px; cursor: pointer; }
summary svg, summary span:last-child { flex: none; color: var(--accent-text); }
summary span:first-of-type { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rename-line { display: flex; gap: 10px; min-width: 0; padding: 3px 10px; font-size: 12px; }
.rename-line > span { min-width: 24px; color: var(--muted); }
.rename-line code { overflow: hidden; text-overflow: ellipsis; white-space: pre; }
del, ins { border-radius: 3px; }
del { background: rgb(210 62 80 / 17%); }
ins { background: rgb(49 160 94 / 20%); text-decoration: none; }
.rename-error { color: var(--text); border-inline-start: 2px solid #d64755; padding-inline-start: 9px; margin-top: 12px; overflow-wrap: anywhere; }
footer { justify-content: flex-end; border-top: 1px solid var(--popup-border); background: transparent; }
.cpp-rename footer button { min-height: 34px; padding: 0 14px; border-radius: 8px; }
.cpp-rename footer .primary { background: var(--action-background); color: var(--action-color); }
.cpp-rename footer .primary:hover:enabled { background: var(--action-background-hover); }
.cpp-rename button:disabled { opacity: 0.55; }
.rename-back { margin-right: auto; }
</style>
