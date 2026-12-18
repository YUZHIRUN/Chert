<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { Search, Download, FolderOpen, Trash2, X, Check, ArrowUpCircle } from '@lucide/vue'
import { languages, languageGroup, toolchains, modeCatalog, latestModeVersion, supportCatalog, serviceForGroup } from '../desktop/languages.ts'
import { languageState, enabled } from './languagePackages.js'
import FileGlyph from './FileGlyph.vue'
import PaneDivider from './PaneDivider.vue'
import LanguageSupport from './LanguageSupport.vue'
import LanguageTools from './LanguageTools.vue'
import LanguageDiagnostics from './LanguageDiagnostics.vue'

const props = defineProps({ initial: String, activeLanguage: String, diagnostics: Map })
const entries = new Map()
for (const [language, spec] of Object.entries(languages)) {
  if (language === 'text' || language === 'vue') continue
  const id = languageGroup(language)
  if (!entries.has(id)) entries.set(id, {
    id, label: toolchains[id]?.label ?? spec.label, extensions: [], optional: !!modeCatalog[id],
  })
  entries.get(id).extensions.push(...spec.extensions)
}
const choice = ref(entries.has(props.initial) ? props.initial : 'cpp')
const filter = ref('')
const pane = ref()
const search = ref()
const list = ref()
const browser = ref()
const browserWidth = ref(0)
const ratioKey = 'chert.languages.directoryRatio'
const savedRatio = Number(localStorage.getItem(ratioKey))
const ratio = ref(savedRatio > 0 && savedRatio < 1 ? savedRatio : null)
const minimum = computed(() => Math.min(158, browserWidth.value * 0.35))
const maximum = computed(() => Math.max(minimum.value, Math.min(browserWidth.value / 2, browserWidth.value - 338)))
const clampWidth = width => Math.max(minimum.value, Math.min(maximum.value, width))
const directoryWidth = computed(() => clampWidth(ratio.value === null
  ? Math.min(222, browserWidth.value * 0.26)
  : browserWidth.value * ratio.value))

function resize(width) {
  if (!browserWidth.value) return
  ratio.value = clampWidth(width) / browserWidth.value
  localStorage.setItem(ratioKey, String(ratio.value))
}
function resetSplit() {
  ratio.value = null
  localStorage.removeItem(ratioKey)
}
function clearSearch() {
  filter.value = ''
  search.value.focus()
}
const busy = ref('')
const failure = ref('')
const confirming = ref(false)
const current = computed(() => entries.get(choice.value))
const hasSyntax = item => !item.optional || !!languageState.value.packages[item.id]
const toolsFor = id => id === 'python' ? ['python', 'pythonFormat'] : supportCatalog[id] ? [id] : []
const hasTools = (id, active = false) => toolsFor(id).some(key => {
  const tool = languageState.value.support?.[key]
  return active ? tool?.enabled : !!tool
})
const installed = item => hasSyntax(item) || hasTools(item.id)
const version = computed(() => languageState.value.packages[choice.value])
const groups = computed(() => {
  const query = filter.value.trim().toLowerCase().replace(/^\./, '')
  const results = [...entries.values()].filter(item =>
    [item.label, item.id, ...item.extensions, ...toolsFor(item.id).map(id => supportCatalog[id].name), ...(toolchains[item.id]?.tools ?? [])]
      .some(value => value.toLowerCase().includes(query)))
  return [
    { id: 'installed', label: '已安装', items: results.filter(installed) },
    { id: 'available', label: '可安装', items: results.filter(item => !installed(item)) },
  ].filter(group => group.items.length)
})
const toggleLabel = computed(() => choice.value === 'cpp' ? 'C/C++ 语言服务' : current.value.label + ' 语法着色')
const information = computed(() => {
  if (choice.value === 'cpp') return enabled('cpp')
    ? '使用 clangd 提供补全、导航和诊断，使用 clang-format 格式化代码。'
    : '语言服务已停用。保留基础着色、工程配置和工具路径。'
  if (choice.value === 'python') return '解释器用于查找工程依赖，所有工程共用。可手动选择虚拟环境。语法着色不依赖解释器，补全和诊断需启用 Pyright。'
  if (current.value.optional) return version.value
    ? '按需加载语法着色，停用后保留已安装的文件。'
    : supportCatalog[choice.value] ? '语法着色和语言服务可以分别安装和停用。' : '安装后支持语法着色。未安装时仍可打开和编辑文件。'
  return '内置语法着色，打开这类文件时加载。'
})
function reveal() {
  list.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
}
function navigate(event) {
  if (event.isComposing) return
  event.preventDefault()
  const buttons = [...list.value.querySelectorAll('button')]
  const index = buttons.indexOf(document.activeElement)
  const direction = event.key === 'ArrowUp' ? -1 : 1
  const button = buttons[Math.max(0, Math.min(buttons.length - 1, index + direction))]
  if (button) { button.focus(); button.click() }
}
async function change(action) {
  if (busy.value) return
  const id = choice.value
  busy.value = id
  confirming.value = false
  failure.value = ''
  try {
    await window.chert.changeLanguage(id, action)
    await nextTick()
    reveal()
  } catch (error) {
    if (choice.value === id) failure.value = String(error.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  } finally { busy.value = '' }
}
watch(choice, () => {
  confirming.value = false
  failure.value = ''
  pane.value.scrollTop = 0
})
watch(browser, (element, previous, cleanup) => {
  if (!element) return
  const measure = () => { browserWidth.value = element.clientWidth }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(element)
  cleanup(() => observer.disconnect())
  nextTick(reveal)
}, { flush: 'post' })
watch(filter, query => {
  if (!query) reveal()
  else list.value.scrollTop = 0
}, { flush: 'post' })
</script>

<template>
  <div ref="browser" class="language-browser">
    <aside id="language-directory" class="language-directory" :style="{ flexBasis: directoryWidth + 'px' }">
      <label class="language-filter">
        <Search :size="14" />
        <input ref="search" v-model="filter" placeholder="搜索语言或扩展名" aria-label="搜索语言或扩展名"
          @keydown.down="navigate" @keydown.enter="navigate"
          @keydown.esc="filter && ($event.preventDefault(), $event.stopPropagation(), filter = '')" />
        <button v-if="filter" type="button" aria-label="清除语言搜索" @click="clearSearch"><X :size="13" /></button>
      </label>
      <div ref="list" class="language-list" @keydown.down="navigate" @keydown.up="navigate">
        <p v-if="!groups.length">没有匹配的语言</p>
        <section v-for="group in groups" :key="group.id" :aria-label="group.label">
          <h4>{{ group.label }} <span>{{ group.items.length }}</span></h4>
          <button v-for="item in group.items" :key="item.id" type="button"
            :aria-pressed="choice === item.id" :aria-label="item.label" :disabled="!!busy"
            :title="item.label + ' · ' + item.extensions.join(', ')" @click="choice = item.id">
            <FileGlyph :name="'sample.' + item.extensions[0]" :size="16" />
            <span>{{ item.label }}</span>
            <Download v-if="!installed(item)" :size="13" />
            <small v-else-if="!(hasSyntax(item) && enabled(item.id)) && !hasTools(item.id, true)">停用</small>
          </button>
        </section>
      </div>
    </aside>
    <PaneDivider label="调整语言列表和详情宽度"
      controls="language-directory language-detail" hint="左右拖动调整宽度，双击恢复默认比例"
      :value="directoryWidth" :minimum="minimum" :maximum="maximum"
      @resize="resize" @reset="resetSplit" />
    <div id="language-detail" ref="pane" class="language-detail">
      <header>
        <h3>{{ current.label }}</h3>
        <span>{{ current.optional ? (version ? '语法包 v' + version : hasTools(choice) ? '已安装工具' : '可安装') : '内置' }}</span>
        <label v-if="hasSyntax(current)" class="language-toggle">
          {{ choice === 'cpp' ? '语言服务' : '语法着色' }}
          <button type="button" role="switch" class="switch" :aria-label="toggleLabel"
            :aria-checked="enabled(choice)" :disabled="!!busy"
            @click="change(enabled(choice) ? 'disable' : 'enable')"><i /></button>
        </label>
      </header>
      <p class="language-ext">{{ current.extensions.map(ext => '.' + ext).join('   ') }}</p>
      <p class="language-note">{{ information }}</p>
      <LanguageDiagnostics v-if="serviceForGroup(choice)" :key="choice" :group="choice"
        :active-language="activeLanguage" :diagnostics="diagnostics" />
      <LanguageTools v-if="choice === 'python'" group="python" />
      <div v-if="current.optional" class="prefs-group package-box">
        <h4>CodeMirror 语法包</h4>
        <p><template v-if="choice === 'python'">Lezer Python · </template>@codemirror/legacy-modes · {{ latestModeVersion }} · MIT</p>
        <div class="compile-actions">
          <template v-if="confirming">
            <span>卸载 {{ current.label }} 语法包？</span>
            <button class="compile-action" @click="confirming = false">取消</button>
            <button class="compile-action" @click="change('uninstall')">确认卸载</button>
          </template>
          <template v-else>
            <button v-if="!version || version !== latestModeVersion" class="compile-action" aria-pressed="true"
              :disabled="!!busy" @click="change('install')">
              <ArrowUpCircle v-if="version" :size="14" /><Download v-else :size="14" />{{ version ? '更新' : '安装' }}
            </button>
            <span v-else class="package-current"><Check :size="14" />已是最新版本</span>
            <button class="compile-action" :disabled="!!busy" @click="change('offline')"><FolderOpen :size="14" />离线安装…</button>
            <button v-if="version" class="compile-action" :disabled="!!busy" @click="confirming = true"><Trash2 :size="14" />卸载</button>
          </template>
        </div>
        <p>首次下载约 486 KiB，各语言共享。离线安装可选择官方 .tgz 文件。</p>
      </div>
      <p v-if="busy === choice" role="status">正在处理…</p>
      <p v-if="failure" role="alert" class="compile-error">{{ failure }}</p>
      <LanguageSupport v-for="id in toolsFor(choice)" :key="id" :group="id" :locked="!!busy"
        @pending="pending => busy = pending ? 'support' : ''" />
      <slot v-if="choice === 'cpp'" />
      <template v-if="toolchains[choice] && choice !== 'python'">
        <h3 class="cpp-tools-title">工具链</h3>
        <p v-if="choice === 'cpp'" class="compile-help">本机所有工程共用。更换 clangd 后会重新加载语言服务。</p>
        <p v-else-if="choice === 'web'" class="compile-help">安装包包含 TypeScript 5.9.3，也可手动选择官方 5.8.3 或 5.9.3。自动检测不到 Node.js 18 及以上版本时使用内置运行时。</p>
        <p v-else class="compile-help">本机工具检测仅确认安装状态，暂未接入语义补全和诊断。</p>
        <LanguageTools :group="choice" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.language-browser { display: flex; height: 100%; min-height: 0; }
.language-directory {
  display: flex;
  flex-direction: column;
  flex: none;
  min-width: 0;
  border-right: 1px solid var(--fine);
}
.language-filter {
  margin: 17px 11px 3px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 9px;
  min-height: 33px;
  border: 1px solid var(--input);
  border-radius: 8px;
  color: var(--muted);
  background: var(--surface);
}
.language-filter:focus-within { border-color: var(--primary); box-shadow: 0 0 0 2px var(--focus); }
.language-filter input { min-width: 0; flex: 1; outline: none; box-shadow: none; padding: 0; border: 0; background: transparent; color: var(--text); font: inherit; font-size: 12px; }
.language-filter button { display: grid; padding: 3px; border-radius: 4px; }
.language-filter button:hover { background: var(--hover); color: var(--text); }
.language-list { flex: 1; min-height: 0; overflow: hidden auto; overscroll-behavior: contain; padding: 0 9px 12px; }
.language-list section + section { margin-top: 10px; }
.language-list h4, .language-list p {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  padding: 9px 8px 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}
.language-list h4 span { font-weight: 400; font-variant-numeric: tabular-nums; }
.language-list button { display: flex; align-items: center; gap: 7px; width: 100%; padding: 7px 8px; border-radius: 7px; text-align: left; margin: 2px 0; }
.language-list button > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.language-list button > small, .language-list button > svg:last-child { color: var(--muted); margin: 0; }
.language-list button:hover { background: var(--hover); }
.language-list button[aria-pressed=true] { color: var(--accent-text); font-weight: 600; background: var(--selected); }
.language-detail { flex: 1; overflow: auto; min-width: 0; padding: 20px clamp(14px, 2vw, 24px) 28px; }
.language-detail header { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.language-detail header h3 { margin: 0; font-size: 17px; color: var(--title); }
.language-detail header > span { padding: 2px 7px; border-radius: 5px; background: var(--selected); font-size: 11px; color: var(--accent-text); }
.language-toggle, .package-current { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; }
.language-toggle { margin-left: auto; }
.package-current { color: var(--accent-text); padding-right: 5px; }
.language-ext, .language-note, .package-box p { font-size: 12px; margin: 8px 0; line-height: 1.65; color: var(--muted); }
.language-note { margin-bottom: 18px; }
.language-ext { white-space: pre-wrap; color: var(--accent-text); }
.package-box h4 { margin: 0; }
.package-box .compile-actions { margin: 14px 0; }
.package-box p:last-child { margin-bottom: 0; }
@media (max-width: 880px) {
  .language-detail { padding: 14px; }
  .language-list button { font-size: 12px; }
}
</style>
