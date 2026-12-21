<script setup>
import { computed, nextTick, onMounted, ref, shallowRef } from 'vue'
import { ChevronLeft, ChevronRight, ExternalLink, Pencil, X } from '@lucide/vue'
import FileGlyph from './FileGlyph.vue'
import { workspacePathLabel } from './workspacePaths.js'

const props = defineProps({ request: Object, roots: Array, prepare: Function, apply: Function })
const emit = defineEmits(['close', 'jump', 'error', 'changed'])
const surface = ref(null)
const stage = ref(new Map())
const changed = ref(new Map())
const issues = ref([])
const applying = ref(false)
const currentPage = ref(0)
const editing = shallowRef(null)
const editField = ref(null)
const scroller = ref(null)
const pageSize = 36
const rows = props.request.files.flatMap(({ path, matches }) =>
  matches.map((match) => ({ id: match, path, match })),
)
const totalPages = Math.max(1, Math.ceil(rows.length / pageSize))
const page = computed(() => {
  const start = currentPage.value * pageSize
  const files = new Map()
  for (const row of rows.slice(start, start + pageSize)) {
    if (!files.has(row.path)) files.set(row.path, [])
    files.get(row.path).push(row)
  }
  return files
})
function pageTo(index) {
  currentPage.value = Math.max(0, Math.min(totalPages - 1, index))
  editing.value = null
  scroller.value.scrollTop = 0
}
async function edit(row) {
  editing.value = row.id
  await nextTick()
  const field = Array.isArray(editField.value) ? editField.value[0] : editField.value
  field?.focus()
  field?.select()
}
function stageText(row, value) {
  if (value === row.match.matched) stage.value.delete(row.id)
  else stage.value.set(row.id, value)
}
async function applyEdits() {
  if (applying.value || !stage.value.size) return
  applying.value = true
  editing.value = null
  issues.value = []
  const staged = new Map()
  for (const row of rows) {
    if (!stage.value.has(row.id)) continue
    if (!staged.has(row.path)) staged.set(row.path, [])
    staged.get(row.path).push(row)
  }
  try {
    const preview = await props.prepare({
      ...props.request,
      replacement: '',
      files: [...staged].map(([path, items]) => ({ path, matches: items.map((row) => row.match) })),
    })
    const valid = new Set(preview.files.filter((file) => !file.message).map((file) => file.path))
    const selections = [...staged]
      .filter(([path]) => valid.has(path))
      .map(([path, items]) => ({
        path,
        matches: items.map((row, index) => ({ index, replacement: stage.value.get(row.id) })),
      }))
    const result = await props.apply(preview, selections)
    issues.value = result.files.filter((file) => file.status !== 'applied' || file.message)
    for (const file of result.files) {
      if (file.status !== 'applied') continue
      for (const row of staged.get(file.path) || []) {
        row.appliedText = stage.value.get(row.id)
        stage.value.delete(row.id)
      }
      changed.value.set(file.path, file.buffer ? '待保存' : '已写入磁盘')
    }
    if (result.files.some((file) => file.status === 'applied')) emit('changed')
    if (issues.value.length) scroller.value.scrollTop = 0
  } catch (error) {
    emit('error', error)
  } finally {
    applying.value = false
  }
}
const hasPending = () => applying.value || stage.value.size > 0
async function canClose() {
  return !applying.value && (!stage.value.size || (await window.chert.discard('多文件片段')))
}
async function leave(hit) {
  if (!(await canClose())) return
  if (hit) emit('jump', hit)
  else emit('close')
}
defineExpose({ applyEdits, canClose, hasPending })
onMounted(() => surface.value.focus())
</script>

<template>
  <section ref="surface" class="project-snippets" aria-label="多文件片段视图" tabindex="-1">
    <header class="snippet-title">
      <div>
        <h2>多文件片段</h2>
        <p>
          {{ request.query }} · {{ request.files.length }} 个文件 · {{ rows.length }} 处匹配
          <span v-if="request.limited"> · 结果已截断</span>
          <span v-if="changed.size" role="status" title="重新搜索可刷新匹配位置"> · 已更新 {{ changed.size }} 个文件</span>
        </p>
      </div>
      <div class="snippet-actions">
        <button
          type="button"
          class="primary"
          :disabled="!stage.size || applying"
          @click="applyEdits"
        >
          {{ applying ? '正在应用…' : stage.size ? '应用 ' + stage.size + ' 处编辑' : '应用编辑' }}
        </button>
        <button
          type="button"
          class="snippet-icon"
          aria-label="关闭多文件片段"
          :disabled="applying"
          @click="leave()"
        >
          <X :size="16" />
        </button>
      </div>
    </header>
    <div ref="scroller" class="snippet-scroll">
      <ul v-if="issues.length" class="snippet-report" aria-live="polite">
        <li v-for="file in issues" :key="file.path">
          <strong>{{ workspacePathLabel(file.path, roots) }}</strong>
          <span>{{ file.message || (file.status === 'conflict' ? '发生冲突' : '更新失败') }}</span>
        </li>
      </ul>
      <section v-for="[path, matches] in page" :key="path" class="snippet-file">
        <h3>
          <FileGlyph :name="path" :size="15" />{{ workspacePathLabel(path, roots) }}
          <span v-if="changed.has(path)" class="snippet-state">{{ changed.get(path) }}</span>
        </h3>
        <div
          v-for="row in matches"
          :key="row.match.line + ':' + row.match.column"
          class="snippet-row"
        >
          <button
            type="button"
            class="snippet-line"
            :aria-label="
              '跳到第 ' + (row.match.line + 1) + ' 行第 ' + (row.match.column + 1) + ' 列'
            "
            :disabled="changed.has(path)"
            :title="changed.has(path) ? '重新搜索可刷新匹配位置' : undefined"
            @click="leave(row.match)"
          >
            {{ row.match.line + 1 }}<ExternalLink :size="12" />
          </button>
          <div class="snippet-content">
            <code
              ><span>{{ row.match.before }}</span
              ><mark>{{ stage.get(row.id) ?? row.appliedText ?? (row.match.matched || '插入点') }}</mark
              ><span>{{ row.match.after }}</span></code
            >
            <textarea
              v-if="editing === row.id"
              ref="editField"
              :aria-label="'编辑第 ' + (row.match.line + 1) + ' 行的匹配'"
              rows="2"
              :value="stage.get(row.id) ?? row.match.matched"
              :disabled="applying"
              @input="stageText(row, $event.target.value)"
              @keydown.esc.prevent="editing = null"
              @keydown.ctrl.enter.prevent="editing = null"
            ></textarea>
          </div>
          <button
            v-if="
              !changed.has(path) &&
              !row.match.large &&
              (row.match.matchLength ?? row.match.matched.length) === row.match.matched.length
            "
            type="button"
            class="snippet-icon"
            :aria-label="'编辑第 ' + (row.match.line + 1) + ' 行的匹配'"
            :disabled="applying"
            @click="edit(row)"
          >
            <Pencil :size="14" />
          </button>
          <span v-else-if="!changed.has(path)" class="snippet-state">只读片段</span>
        </div>
      </section>
    </div>
    <div v-if="totalPages > 1" class="snippet-pages">
      <button
        type="button"
        class="snippet-icon"
        aria-label="上一页"
        :disabled="!currentPage || applying"
        @click="pageTo(currentPage - 1)"
      >
        <ChevronLeft :size="15" />
      </button>
      <span>{{ currentPage + 1 }} / {{ totalPages }}</span>
      <button
        type="button"
        class="snippet-icon"
        aria-label="下一页"
        :disabled="currentPage + 1 >= totalPages || applying"
        @click="pageTo(currentPage + 1)"
      >
        <ChevronRight :size="15" />
      </button>
    </div>
  </section>
</template>

<style scoped>
.project-snippets {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--canvas);
  color: var(--text);
}
.snippet-title,
.snippet-pages {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--fine);
  background: var(--surface);
}
.snippet-title > div:first-child {
  min-width: 0;
}
.snippet-title h2,
.snippet-file h3 {
  margin: 0;
  color: var(--title);
  font-size: 14px;
}
.snippet-title p {
  margin: 3px 0 0;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.snippet-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.snippet-actions .primary {
  border-radius: 7px;
  padding: 7px 11px;
}
.snippet-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  color: var(--muted);
}
.snippet-icon:hover:enabled,
.snippet-line:hover {
  background: var(--hover);
  color: var(--accent-text);
}
.snippet-scroll {
  flex: 1;
  overflow: auto;
  min-height: 0;
  padding: 12px 16px;
}
.snippet-file {
  overflow: hidden;
  margin-bottom: 10px;
  border: 1px solid var(--fine);
  border-radius: 8px;
}
.snippet-file h3 {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  background: var(--panel);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.snippet-file h3 svg {
  flex: none;
  color: var(--accent-text);
}
.snippet-row {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) max-content;
  align-items: start;
  gap: 8px;
  padding: 4px 7px;
  border-top: 1px solid var(--fine);
}
.snippet-line {
  display: flex;
  gap: 3px;
  justify-content: space-between;
  align-items: center;
  padding: 4px 3px;
  border-radius: 4px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.snippet-file h3 .snippet-state {
  margin-left: auto;
  flex: none;
}
.snippet-state {
  align-self: center;
  font-weight: 400;
  font-size: 11px;
  color: var(--muted);
}
.snippet-content code {
  display: block;
  padding: 4px 0;
  font: 12px/1.55 var(--editor-font);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.snippet-content mark {
  background: var(--selected);
  color: var(--accent-text);
  border-radius: 2px;
}
.snippet-content textarea {
  display: block;
  width: 100%;
  resize: vertical;
  padding: 7px;
  border: 1px solid var(--input);
  border-radius: 6px;
  background: var(--surface);
  color: var(--title);
  font: 12px/1.4 var(--editor-font);
}
.snippet-content textarea:focus-visible {
  outline: 1px solid var(--primary);
}
.snippet-report {
  padding: 9px 12px;
  margin: 0 0 10px;
  border: 1px solid var(--fine);
  border-radius: 7px;
}
.snippet-report li {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 12px;
}
.snippet-pages {
  justify-content: flex-end;
  padding: 4px 16px;
  border-top: 1px solid var(--fine);
  border-bottom: 0;
}
</style>
