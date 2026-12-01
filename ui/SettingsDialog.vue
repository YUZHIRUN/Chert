<script setup>
import { ref, nextTick } from 'vue'
import { Check, Minus, Plus } from '@lucide/vue'

const appearance = defineModel('appearance', { required: true })
const fontSize = defineModel('fontSize', { required: true })
const lineNumbers = defineModel('lineNumbers', { required: true })
const wrap = defineModel('wrap', { required: true })
const panel = ref('appearance')
const dialog = ref(null)
const heading = ref(null)
const opened = ref(false)
const sections = [
  ['appearance', '外观'],
  ['editor', '编辑器'],
]
const modes = [
  ['system', '跟随系统'],
  ['light', '浅色'],
  ['dark', '深色'],
]
let opener
function showModal(trigger = document.activeElement) {
  if (dialog.value.open) return
  opener = trigger
  panel.value = 'appearance'
  dialog.value.showModal()
  opened.value = true
  heading.value.focus()
}
function close() {
  dialog.value.close()
  restoreFocus()
}
function restoreFocus() {
  if (!opened.value || dialog.value.open) return
  opened.value = false
  if (opener?.isConnected && opener !== document.body) opener.focus()
  else document.querySelector('.rail-bottom')?.focus()
}
function containFocus(event) {
  const controls = [...dialog.value.querySelectorAll('button, input')].filter(
    (element) => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length,
  )
  const first = controls[0],
    last = controls.at(-1)
  if (event.shiftKey && [first, heading.value].includes(document.activeElement)) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first?.focus()
  }
}
async function navigate(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  panel.value =
    event.key === 'Home'
      ? 'appearance'
      : event.key === 'End'
        ? 'editor'
        : panel.value === 'editor'
          ? 'appearance'
          : 'editor'
  await nextTick()
  document.getElementById('tab-' + panel.value)?.focus()
}
function setSize(value) {
  const number = Number(value)
  if (value !== '' && Number.isFinite(number))
    fontSize.value = Math.min(26, Math.max(10, Math.round(number)))
}
defineExpose({ showModal, opened })
</script>
<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="preferences"
      aria-labelledby="prefs-title"
      aria-describedby="prefs-hint"
      @close="restoreFocus"
      @cancel.prevent="close"
      @keydown.tab="containFocus"
    >
      <div class="prefs-frame">
        <header class="prefs-head">
          <h2 id="prefs-title" tabindex="-1" ref="heading">工作台设置</h2>
          <p id="prefs-hint">更改即时生效，并保存在本机。</p>
        </header>
        <div class="prefs-tabs" role="tablist" aria-label="设置类别" @keydown="navigate">
          <button
            v-for="[key, label] in sections"
            :id="'tab-' + key"
            :key="key"
            role="tab"
            :aria-selected="panel === key"
            :tabindex="panel === key ? 0 : -1"
            :aria-controls="'prefs-' + key"
            @click="panel = key"
          >
            {{ label }}
          </button>
        </div>
        <section
          v-show="panel === 'appearance'"
          id="prefs-appearance"
          class="prefs-page"
          role="tabpanel"
          aria-labelledby="tab-appearance"
        >
          <h3>界面主题</h3>
          <div class="theme-options" role="group" aria-label="界面主题">
            <button
              v-for="[mode, label] in modes"
              :key="mode"
              :aria-pressed="mode === appearance"
              @click="appearance = mode"
            >
              <span class="theme-swatch" :class="'swatch-' + mode" aria-hidden="true">
                <span class="swatch-window"><i /><b /><em /><s /></span>
              </span>
              <span class="theme-caption"
                >{{ label }}<Check v-if="mode === appearance" :size="15"
              /></span>
            </button>
          </div>
        </section>
        <section
          v-show="panel === 'editor'"
          id="prefs-editor"
          class="prefs-page"
          role="tabpanel"
          aria-labelledby="tab-editor"
        >
          <div class="setting-row">
            <label for="editor-font">代码字号</label>
            <div class="stepper">
              <button
                aria-label="减小字号"
                :disabled="fontSize <= 10"
                @click="setSize(fontSize - 1)"
              >
                <Minus :size="14" />
              </button>
              <input
                id="editor-font"
                type="number"
                min="10"
                max="26"
                :value="fontSize"
                @change="
                  (e) => {
                    setSize(e.target.value)
                    e.target.value = String(fontSize)
                  }
                "
              />
              <span>px</span
              ><button
                aria-label="增大字号"
                :disabled="fontSize >= 26"
                @click="setSize(fontSize + 1)"
              >
                <Plus :size="14" />
              </button>
            </div>
          </div>
          <div class="setting-row">
            <span id="line-numbers">显示行号</span
            ><button
              class="switch"
              role="switch"
              aria-labelledby="line-numbers"
              :aria-checked="lineNumbers"
              @click="lineNumbers = !lineNumbers"
            >
              <i />
            </button>
          </div>
          <div class="setting-row">
            <span id="wrap-lines">长行自动折行</span
            ><button
              class="switch"
              role="switch"
              aria-labelledby="wrap-lines"
              :aria-checked="wrap"
              @click="wrap = !wrap"
            >
              <i />
            </button>
          </div>
        </section>
        <div class="prefs-foot"><button class="primary" @click="close">完成</button></div>
      </div>
    </dialog>
  </Teleport>
</template>
