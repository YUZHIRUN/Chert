<script setup>
import { computed, nextTick, ref, shallowRef } from 'vue'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  FileCode2,
  FileDiff,
  Pencil,
  X,
} from '@lucide/vue'
import { workspacePathLabel } from './workspacePaths.js'

const props = defineProps({
  roots: { type: Array, required: true },
  applyReplacement: { type: Function, required: true },
})
const emit = defineEmits(['applied', 'restore-focus'])
const dialog = ref(null)
const heading = ref(null)
const plan = shallowRef(null)
const report = shallowRef(null)
const selection = ref(new Map())
const overrides = ref(new Map())
const collapsed = ref(new Set())
const matchPages = ref(new Map())
const filePage = ref(0)
const filePageSize = 16
const matchPageSize = 12
const editing = shallowRef(null)
const fullDifference = shallowRef(null)
const detailLimit = 1000
function visibleText(value, path, index) {
  if (
    value.length <= detailLimit ||
    (fullDifference.value?.path === path && fullDifference.value.index === index)
  )
    return value
  return value.slice(0, detailLimit) + '…'
}
const applying = ref(false)
const wasLimited = ref(false)
const stale = ref(false)
const errorText = ref('')
let opener
const files = computed(() => plan.value?.files || [])
const availableCount = computed(() =>
  files.value.reduce((sum, file) => sum + (file.message ? 0 : file.matches.length), 0),
)
const selectedCount = computed(() =>
  [...selection.value.values()].reduce((sum, selected) => sum + selected.size, 0),
)
const selectedFiles = computed(
  () => [...selection.value.values()].filter((selected) => selected.size).length,
)
const selectedFor = (path) => selection.value.get(path)
const fileCount = computed(() => (report.value?.files || files.value).length)
const filePages = computed(() => Math.ceil(fileCount.value / filePageSize))
const visibleFiles = computed(() =>
  (report.value?.files || files.value).slice(
    filePage.value * filePageSize,
    (filePage.value + 1) * filePageSize,
  ),
)
const nameOf = (path) => path.split(/[\\/]/).pop()
const position = (match) => '第 ' + (match.line + 1) + ' 行第 ' + (match.column + 1) + ' 列'
const finalText = (file, index) =>
  overrides.value.get(file.path)?.get(index) ?? file.matches[index].replacement
const reportSummary = computed(() => {
  if (!report.value) return ''
  let applied = 0,
    conflicts = 0,
    failed = 0,
    drafts = 0
  for (const file of report.value.files) {
    if (file.status === 'applied') {
      applied += file.count
      if (file.buffer) drafts++
    } else if (file.status === 'conflict') conflicts++
    else failed++
  }
  return [
    '已应用 ' + applied + ' 处替换',
    drafts ? drafts + ' 个文件待保存' : '',
    conflicts ? conflicts + ' 个文件冲突' : '',
    failed ? failed + ' 个文件失败' : '',
  ]
    .filter(Boolean)
    .join(' · ')
})
function setFile(file, checked) {
  if (file.message) return
  selection.value.set(file.path, new Set(checked ? file.matches.keys() : []))
}
function setAll(checked) {
  for (const file of files.value) setFile(file, checked)
}
function setHit(path, index, checked) {
  const selected = selectedFor(path)
  if (checked) selected.add(index)
  else selected.delete(index)
}
function setOverride(file, index, text) {
  let edits = overrides.value.get(file.path)
  if (!edits) {
    overrides.value.set(file.path, new Map())
    edits = overrides.value.get(file.path)
  }
  if (text === file.matches[index].replacement) edits.delete(index)
  else edits.set(index, text)
}
function toggleFile(path) {
  if (collapsed.value.has(path)) collapsed.value.delete(path)
  else collapsed.value.add(path)
}
function shownMatches(file) {
  const start = (matchPages.value.get(file.path) || 0) * matchPageSize
  return file.matches
    .slice(start, start + matchPageSize)
    .map((match, offset) => ({ match, index: start + offset }))
}
async function edit(path, index) {
  editing.value = { path, index }
  await nextTick()
  dialog.value?.querySelector('textarea')?.focus()
}
function finishEdit(event) {
  const row = event.currentTarget.closest('.replace-hit')
  editing.value = null
  nextTick(() => row?.querySelector('.edit-one')?.focus())
}
async function show(newPlan, limited, trigger) {
  fullDifference.value = null
  opener = trigger
  plan.value = newPlan
  wasLimited.value = limited
  report.value = null
  stale.value = false
  errorText.value = ''
  selection.value = new Map()
  overrides.value = new Map()
  collapsed.value = new Set()
  matchPages.value = new Map()
  filePage.value = 0
  editing.value = null
  setAll(true)
  await nextTick()
  dialog.value?.showModal()
  heading.value?.focus()
}
function close() {
  if (!applying.value) dialog.value.close()
}
function onClose() {
  plan.value = null
  report.value = null
  overrides.value.clear()
  selection.value.clear()
  if (opener?.isConnected && !opener.disabled) opener.focus()
  else emit('restore-focus')
}
function invalidate() {
  if (plan.value && !report.value && !applying.value) stale.value = true
}
async function apply() {
  if (!selectedCount.value || applying.value || stale.value || report.value) return
  applying.value = true
  editing.value = null
  errorText.value = ''
  try {
    const selected = files.value
      .filter((file) => selectedFor(file.path)?.size)
      .map((file) => ({
        path: file.path,
        matches: [...selectedFor(file.path)]
          .sort((left, right) => left - right)
          .map((index) => ({ index, replacement: finalText(file, index) })),
      }))
    report.value = await props.applyReplacement(plan.value, selected)
    filePage.value = 0
    emit('applied')
    await nextTick()
    heading.value?.focus()
  } catch (error) {
    stale.value = true
    errorText.value = String(error?.message || error).replace(
      /^Error invoking remote method '[^']+': (Error: )?/,
      '',
    )
  } finally {
    applying.value = false
  }
}
defineExpose({ show, invalidate })
</script>
<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="replace-preview preferences"
      aria-label="替换预览"
      @cancel.prevent="close"
      @close="onClose"
    >
      <div v-if="plan" class="replace-frame">
        <header class="prefs-head preview-header">
          <span class="dialog-icon"><FileDiff :size="20" /></span>
          <div>
            <h2 ref="heading" tabindex="-1">{{ report ? '替换结果' : '替换预览' }}</h2>
            <p v-if="report" role="status">{{ reportSummary }}</p>
            <p v-else>勾选要应用的改动，可单独编辑每处替换文本。</p>
          </div>
          <button
            class="icon-button close-dialog"
            title="关闭"
            aria-label="关闭替换预览"
            :disabled="applying"
            @click="close"
          >
            <X :size="17" />
          </button>
        </header>
        <div v-if="!report" class="selection-bar">
          <label>
            <input
              type="checkbox"
              aria-label="选择全部匹配"
              :checked="availableCount > 0 && selectedCount === availableCount"
              :indeterminate="selectedCount > 0 && selectedCount < availableCount"
              :disabled="!availableCount || applying || stale"
              @change="setAll($event.target.checked)"
            />
            全选
          </label>
          <span>已选 {{ selectedFiles }} 个文件，{{ selectedCount }} 处匹配</span>
        </div>
        <div
          v-if="!report && (stale || wasLimited || errorText)"
          class="preview-notice"
          role="status"
        >
          <span v-if="errorText">{{ errorText }}</span>
          <span v-if="stale">请关闭并重新预览，以获取最新结果。</span>
          <span v-else-if="wasLimited">仅预览当前已列出的匹配。可缩小搜索范围查看更多结果。</span>
        </div>
        <div class="preview-scroll" :aria-busy="applying">
          <template v-if="report">
            <div
              v-for="file in visibleFiles"
              :key="file.path"
              :data-path="file.path"
              class="replace-report-file"
            >
              <div class="report-title">
                <FileCode2 :size="15" /><strong>{{ workspacePathLabel(file.path, roots) }}</strong>
              </div>
              <p :class="{ problem: file.status !== 'applied' }">
                {{
                  file.status === 'applied'
                    ? '已替换 ' + file.count + ' 处' + (file.buffer ? ' · 待保存' : '')
                    : file.status === 'conflict'
                      ? '发生冲突'
                      : '替换失败'
                }}<template v-if="file.message"> · {{ file.message.replace(/^(?:冲突|失败)[：:]\s*/, '') }}</template>
              </p>
            </div>
          </template>
          <template v-else>
            <section
              v-for="file in visibleFiles"
              :key="file.path"
              :data-path="file.path"
              class="replace-file"
            >
              <div class="replace-file-head">
                <input
                  type="checkbox"
                  :aria-label="'选择文件 ' + nameOf(file.path)"
                  :checked="
                    !!selectedFor(file.path)?.size &&
                    selectedFor(file.path).size === file.matches.length
                  "
                  :indeterminate="
                    !!selectedFor(file.path)?.size &&
                    selectedFor(file.path).size < file.matches.length
                  "
                  :disabled="Boolean(file.message) || !file.matches.length || applying || stale"
                  @change="setFile(file, $event.target.checked)"
                />
                <button
                  class="file-disclosure"
                  :aria-expanded="!collapsed.has(file.path)"
                  :title="file.path"
                  @click="toggleFile(file.path)"
                >
                  <component
                    :is="collapsed.has(file.path) ? ChevronRight : ChevronDown"
                    :size="13"
                  />
                  <FileCode2 :size="15" />
                  <strong>{{ workspacePathLabel(file.path, roots) }}</strong>
                  <span v-if="file.buffer" class="buffer-state">未保存</span>
                  <small v-if="!file.message">{{ file.matches.length }} 处</small>
                </button>
              </div>
              <template v-if="!collapsed.has(file.path)">
                <p v-if="file.message" class="file-problem">{{ file.message }}</p>
                <div
                  v-for="{ match, index } in shownMatches(file)"
                  v-else
                  :key="index"
                  class="replace-hit"
                  :data-line="match.line"
                  :data-column="match.column"
                  :class="{ omitted: !selectedFor(file.path)?.has(index) }"
                >
                  <div class="hit-head">
                    <label>
                      <input
                        type="checkbox"
                        :aria-label="'选择' + position(match)"
                        :checked="!!selectedFor(file.path)?.has(index)"
                        :disabled="applying || stale"
                        @change="setHit(file.path, index, $event.target.checked)"
                      />
                      <span>{{ position(match) }}</span>
                    </label>
                    <button
                      v-if="editing?.path !== file.path || editing?.index !== index"
                      class="icon-button edit-one"
                      :aria-label="'编辑' + position(match) + '的替换文本'"
                      title="编辑此处替换文本"
                      :disabled="applying || stale"
                      @click="edit(file.path, index)"
                    >
                      <Pencil :size="13" />
                    </button>
                    <button v-else class="edit-done" aria-label="完成编辑" @click="finishEdit">
                      <Check :size="13" />完成
                    </button>
                  </div>
                  <div class="diff-line removed" aria-label="替换前">
                    <span aria-hidden="true">−</span
                    ><code
                      >{{ match.before
                      }}<mark v-if="match.matched">{{
                        visibleText(match.matched, file.path, index)
                      }}</mark
                      ><i v-else title="零长度匹配"></i>{{ match.after }}</code
                    >
                  </div>
                  <div class="diff-line added" aria-label="替换后">
                    <span aria-hidden="true">+</span
                    ><code
                      >{{ match.before
                      }}<mark v-if="finalText(file, index)">{{
                        visibleText(finalText(file, index), file.path, index)
                      }}</mark
                      ><i v-else title="删除此处匹配"></i>{{ match.after }}</code
                    >
                  </div>
                  <button
                    v-if="
                      Math.max(match.matched.length, finalText(file, index).length) > detailLimit
                    "
                    class="diff-more"
                    @click="
                      fullDifference =
                        fullDifference?.path === file.path && fullDifference.index === index
                          ? null
                          : { path: file.path, index }
                    "
                  >
                    {{
                      fullDifference?.path === file.path && fullDifference.index === index
                        ? '收起长文本'
                        : '查看完整差异'
                    }}
                  </button>
                  <textarea
                    v-if="editing?.path === file.path && editing?.index === index"
                    rows="2"
                    aria-label="单处替换文本"
                    spellcheck="false"
                    :value="finalText(file, index)"
                    :disabled="applying || stale"
                    @input="setOverride(file, index, $event.target.value)"
                    @keydown.esc.stop.prevent="finishEdit"
                    @keydown.ctrl.enter.prevent="finishEdit"
                  ></textarea>
                </div>
                <div v-if="file.matches.length > matchPageSize" class="paging">
                  <button
                    class="icon-button"
                    aria-label="上一页差异"
                    :disabled="!matchPages.get(file.path)"
                    @click="matchPages.set(file.path, matchPages.get(file.path) - 1)"
                  >
                    <ChevronLeft :size="15" />
                  </button>
                  <span
                    >{{ (matchPages.get(file.path) || 0) + 1 }} /
                    {{ Math.ceil(file.matches.length / matchPageSize) }}</span
                  >
                  <button
                    class="icon-button"
                    aria-label="下一页差异"
                    :disabled="
                      ((matchPages.get(file.path) || 0) + 1) * matchPageSize >= file.matches.length
                    "
                    @click="matchPages.set(file.path, (matchPages.get(file.path) || 0) + 1)"
                  >
                    <ChevronRight :size="15" />
                  </button>
                </div>
              </template>
            </section>
          </template>
          <p v-if="!fileCount" class="file-problem">当前没有可预览的改动。</p>
        </div>
        <div v-if="filePages > 1" class="paging file-paging">
          <button
            class="icon-button"
            aria-label="上一页预览文件"
            :disabled="filePage === 0"
            @click="filePage--"
          >
            <ChevronLeft :size="15" />
          </button>
          <span>文件 {{ filePage + 1 }} / {{ filePages }}</span>
          <button
            class="icon-button"
            aria-label="下一页预览文件"
            :disabled="filePage + 1 >= filePages"
            @click="filePage++"
          >
            <ChevronRight :size="15" />
          </button>
        </div>
        <div class="preview-actions">
          <button class="outline" :disabled="applying" @click="close">
            {{ report ? '完成' : '取消' }}
          </button>
          <button
            v-if="!report"
            class="primary"
            aria-label="应用所选替换"
            :disabled="applying || stale || !selectedCount"
            @click="apply"
          >
            {{ applying ? '正在应用…' : '应用所选替换' }}
          </button>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.replace-preview {
  width: min(780px, calc(100vw - 36px));
  height: min(650px, calc(100vh - 48px));
}
.replace-frame {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.preview-header {
  display: flex;
  gap: 13px;
  align-items: center;
  flex: none;
}
.dialog-icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 9px;
  background: var(--selected);
  color: var(--accent-text);
}
.icon-button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 5px;
  color: var(--muted);
  flex: none;
}
.close-dialog {
  margin-left: auto;
}
.selection-bar {
  display: flex;
  gap: 12px;
  align-items: center;
  min-height: 44px;
  padding: 6px 20px;
  color: var(--muted);
  flex-wrap: wrap;
  font-size: 12px;
  border-bottom: 1px solid var(--fine);
}
.selection-bar label,
.hit-head label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 25px;
  cursor: pointer;
}
.selection-bar label {
  color: var(--title);
  font-weight: 550;
}
input[type='checkbox'] {
  width: 15px;
  height: 15px;
  flex: none;
  margin: 0;
  accent-color: var(--primary);
  cursor: pointer;
  box-shadow: none;
}
input[type='checkbox']:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.preview-scroll {
  min-height: 0;
  overflow: auto;
  flex: 1;
  padding: 14px 18px;
  background: var(--panel);
}
.replace-file,
.replace-report-file {
  border: 1px solid var(--fine);
  border-radius: 9px;
  background: var(--canvas);
  overflow: hidden;
  margin-bottom: 10px;
}
.replace-file:last-child,
.replace-report-file:last-child {
  margin-bottom: 0;
}
.replace-file-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  background: var(--surface);
  min-height: 35px;
}
.file-disclosure {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  text-align: left;
  border-radius: 5px;
  padding: 3px;
  color: var(--text);
  font-size: 12px;
}
.file-disclosure strong {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--title);
}
.file-disclosure svg {
  color: var(--muted);
}
.file-disclosure small {
  color: var(--muted);
  margin-left: auto;
  white-space: nowrap;
}
.buffer-state {
  font-size: 11px;
  color: var(--accent-text);
  white-space: nowrap;
}
.replace-hit {
  padding: 4px 10px 9px 16px;
  border-top: 1px solid var(--fine);
}
.hit-head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11px;
}
.hit-head .edit-one,
.hit-head .edit-done {
  margin-left: auto;
}
.edit-done,
.diff-more {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent-text);
  border-radius: 4px;
  padding: 3px 6px;
  font-size: 11px;
}
.diff-line {
  display: grid;
  grid-template-columns: 17px minmax(0, 1fr);
  align-items: start;
  gap: 4px;
  padding: 3px 7px;
  color: var(--text);
  background: color-mix(in srgb, var(--diff-color) 6%, var(--canvas));
}
.diff-line.removed {
  --diff-color: light-dark(#ab373f, #fb9290);
  border-radius: 4px 4px 0 0;
}
.diff-line.added {
  --diff-color: light-dark(#39763b, #8ac896);
  border-radius: 0 0 4px 4px;
}
.diff-line > span {
  color: var(--diff-color);
  text-align: center;
  font-weight: 650;
}
.diff-line code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  max-height: 12em;
  overflow: auto;
  font:
    12px/1.65 'JetBrains Mono',
    Consolas,
    monospace;
}
.diff-line mark {
  color: var(--title);
  background: color-mix(in srgb, var(--diff-color) 22%, transparent);
  border-radius: 2px;
}
.diff-line i {
  display: inline-block;
  width: 2px;
  height: 1em;
  vertical-align: -0.12em;
  background: var(--diff-color);
}
.omitted .diff-line {
  opacity: 0.6;
}
.replace-hit textarea {
  display: block;
  resize: vertical;
  width: 100%;
  min-height: 42px;
  max-height: 180px;
  margin: 6px 0 0;
  padding: 6px 8px;
  border: 1px solid var(--input);
  border-radius: 6px;
  color: var(--text);
  background: var(--canvas);
  font:
    12px/1.6 'JetBrains Mono',
    Consolas,
    monospace;
}
.replace-hit textarea:focus {
  outline: 0;
  border-color: var(--primary);
  box-shadow: 0 0 0 2px var(--focus);
}
.preview-notice,
.file-problem {
  font-size: 12px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.preview-notice {
  display: grid;
  gap: 2px;
  padding: 7px 20px;
  border-bottom: 1px solid var(--fine);
}
.file-problem {
  padding: 8px 12px;
  margin: 0;
}
.replace-report-file {
  padding: 10px 12px;
}
.report-title {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--title);
  overflow-wrap: anywhere;
}
.replace-report-file p {
  margin: 4px 0 0 23px;
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.replace-report-file .problem,
.file-problem {
  color: light-dark(#9a5420, #edb180);
}
.paging {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  color: var(--muted);
  font-size: 11px;
  padding: 2px 8px;
}
.file-paging {
  border-top: 1px solid var(--fine);
}
.preview-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  border-top: 1px solid var(--fine);
  padding: 11px 18px;
  background: var(--surface);
}
.preview-actions button {
  height: 32px;
  padding: 0 14px;
  border-radius: 7px;
}
@media (max-height: 470px) {
  .replace-preview {
    height: calc(100vh - 16px);
  }
  .preview-header {
    padding-block: 9px;
  }
}
@media (max-width: 500px) {
  .replace-preview {
    width: calc(100vw - 16px);
  }
  .preview-header {
    padding: 12px;
  }
  .preview-scroll {
    padding: 8px;
  }
  .selection-bar {
    padding-inline: 12px;
  }
  .dialog-icon {
    display: none;
  }
}
</style>
