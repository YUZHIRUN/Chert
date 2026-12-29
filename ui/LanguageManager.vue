<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { Search, Download, FolderOpen, Trash2, X, Check, ArrowUpCircle, ChevronDown } from '@lucide/vue'
import { isLocalLanguage, bundleFor, coreLanguages, languages, languageGroup, toolchains, latestModeVersion, supportCatalog, serviceForGroup } from '../desktop/languages.ts'
import { languageState, languageInstalled, hasGrammar, enabled } from './languagePackages.js'
import FileGlyph from './FileGlyph.vue'
import PaneDivider from './PaneDivider.vue'
import LanguageSupport from './LanguageSupport.vue'
import LanguageTools from './LanguageTools.vue'
import LanguageDiagnostics from './LanguageDiagnostics.vue'

const props = defineProps({ initial: String, activeLanguage: String, diagnostics: Map, projects: Array })
const entries = new Map()
for (const [language, spec] of Object.entries(languages)) {
  if (language === 'text') continue
  const id = languageGroup(language)
  if (!entries.has(id)) entries.set(id, {
    id, label: toolchains[id]?.label ?? spec.label, extensions: [], optional: !coreLanguages.includes(id),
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
const hasSyntax = item => !item.optional || hasGrammar(item.id)
function toolsFor(id) {
  if (id === 'json') return ['jsonService', 'json']
  if (id === 'css') return [...bundleFor(id).tools, 'tailwind']
  if (bundleFor(id)) return bundleFor(id).tools
  return supportCatalog[id] ? [id] : []
}
const hasTools = (id, active = false) => isLocalLanguage(id)
  ? languageInstalled(id) && (!active || enabled(id)) : toolsFor(id).some(key => {
  const tool = languageState.value.support?.[key]
  return active ? tool?.enabled : !!tool
})
const installed = item => languageInstalled(item.id)
const bundle = computed(() => bundleFor(choice.value))
const partial = item => !installed(item) && (hasGrammar(item.id) ||
  bundleFor(item.id)?.tools.some(key => languageState.value.support?.[key]))
const shownTools = computed(() => toolsFor(choice.value).filter(key =>
  !bundle.value?.tools.includes(key) || languageState.value.support?.[key]))
const local = computed(() => isLocalLanguage(choice.value))
const capabilities = computed(() => local.value
  ? ['语法诊断', '自动补全', ...(choice.value === 'dockerfile' ? [] : ['文件内跳转']),
      ...(['shell', 'sql'].includes(choice.value) ? ['格式化'] : [])]
  : [...new Set(bundle.value?.tools.flatMap(key => supportCatalog[key].capabilities))])
const version = computed(() => languageState.value.packages[choice.value])
const groups = computed(() => {
  const query = filter.value.trim().toLowerCase().replace(/^\./, '')
  const results = [...entries.values()].filter(item =>
    [item.label, item.id, ...item.extensions, ...toolsFor(item.id).map(id => supportCatalog[id].name), ...(toolchains[item.id]?.tools ?? [])]
      .some(value => value.toLowerCase().includes(query)))
  return [
    { id: 'core', label: '内置', items: results.filter(item => !item.optional) },
    { id: 'installed', label: '已安装', items: results.filter(item => item.optional && installed(item)) },
    { id: 'available', label: '可安装', items: results.filter(item => !installed(item)) },
  ].filter(group => group.items.length)
})
const toggleLabel = computed(() => choice.value === 'cpp' ? 'C/C++ 语言服务' : current.value.label + (local.value ? ' 语言包' : ' 语法着色'))
const packageExpanded = ref(false)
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
  packageExpanded.value = false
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
            <span>{{ item.id === 'web' ? 'JavaScript / TS' : item.label }}</span>
            <small v-if="partial(item)">待补齐</small>
            <Download v-else-if="!installed(item)" :size="13" />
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
        <span v-if="!current.optional" class="language-builtin">内置</span>
        <span v-else-if="!bundle" class="language-builtin">仅语法</span>
        <span class="language-ext">{{ ['make', 'dockerfile'].includes(choice) ? current.label + '  ' : '' }}{{ current.extensions.map(ext => '.' + ext).join('  ') }}</span>
        <label v-if="hasSyntax(current)" class="language-toggle">
          {{ local ? '语言包' : choice === 'cpp' ? '语言服务' : '语法着色' }}
          <button type="button" role="switch" class="switch" :aria-label="toggleLabel"
            :aria-checked="enabled(choice)" :disabled="!!busy"
            @click="change(enabled(choice) ? 'disable' : 'enable')"><i /></button>
        </label>
      </header>
      <div v-if="bundle" class="prefs-group package-box">
        <h4>语言包<span v-if="busy === choice" role="status">正在处理…</span><span v-else>{{ installed(current) ? '已安装' : partial(current) ? '待补齐' : '未安装' }}</span></h4>
        <p class="package-summary">{{ local ? 'Tree-sitter · 当前文件' : ['语法着色', ...bundle.tools.map(id => supportCatalog[id].tool === 'web-markup' ? '网页编辑服务' : supportCatalog[id].name)].join(' · ') }}</p>
        <div class="compile-actions">
          <template v-if="confirming">
            <span>卸载 {{ current.label }} 语言包和关联工具？</span>
            <button class="compile-action" @click="confirming = false">取消</button>
            <button class="compile-action" @click="change('uninstall')">确认卸载</button>
          </template>
          <template v-else>
            <button v-if="!installed(current)" class="compile-action" aria-pressed="true" :disabled="!!busy" @click="change('install')">
              <Download :size="14" />{{ partial(current) ? '补齐语言包' : '安装语言包' }}
            </button>
            <button v-if="!installed(current)" class="compile-action" :disabled="!!busy" @click="change('offline')">
              <FolderOpen :size="14" />离线安装…
            </button>
            <button v-if="installed(current) || partial(current)" class="compile-action" :disabled="!!busy" @click="confirming = true">
              <Trash2 :size="14" />卸载
            </button>
            <button type="button" class="tool-details-toggle" aria-controls="bundle-details" :aria-expanded="packageExpanded"
              @click="packageExpanded = !packageExpanded">详情<ChevronDown :size="14" /></button>
          </template>
        </div>
        <div v-if="packageExpanded && !confirming" id="bundle-details" class="tool-details">
          <p class="support-features"><span v-for="feature of capabilities" :key="feature">{{ feature }}</span></p>
          <p v-if="local">Lumis · web-tree-sitter{{ choice === 'sql' ? ' · sql-formatter' : '' }} · MIT</p>
          <p v-if="choice === 'shell'">shfmt · MIT OR Apache-2.0 · BSD-3-Clause</p>
          <p v-for="key in bundle.tools" :key="key">{{ supportCatalog[key].source }} · {{ supportCatalog[key].size }}</p>
          <p>离线安装请选择包含语法和工具原包的目录。</p>
          <div v-if="installed(current)" class="compile-actions" role="group" aria-label="修复语言包">
            <button type="button" class="compile-action" :disabled="!!busy" @click="change('install')">修复语言包</button>
            <button type="button" class="compile-action" :disabled="!!busy" @click="change('offline')"><FolderOpen :size="14" />离线修复…</button>
          </div>
        </div>
      </div>
      <div v-else-if="current.optional" class="prefs-group package-box">
        <h4>语法包<span>{{ version ? 'v' + version : '486 KiB' }}</span></h4>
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
            <button class="compile-action" :disabled="!!busy" title="选择官方 .tgz 语法包" @click="change('offline')"><FolderOpen :size="14" />离线安装…</button>
            <button v-if="version" class="compile-action" :disabled="!!busy" @click="confirming = true"><Trash2 :size="14" />卸载</button>
            <button type="button" class="tool-details-toggle" aria-label="语法包详情" aria-controls="syntax-details"
              :aria-expanded="packageExpanded" @click="packageExpanded = !packageExpanded">详情<ChevronDown :size="14" /></button>
          </template>
        </div>
        <div v-show="packageExpanded && !confirming" id="syntax-details" class="tool-details">
          <p><strong>来源</strong>@codemirror/legacy-modes · {{ latestModeVersion }} · MIT</p>
          <p><strong>离线安装</strong>选择官方 .tgz 文件，各语言共用。</p>
        </div>
      </div>
      <p v-if="!bundle && busy === choice" role="status">正在处理…</p>
      <p v-if="failure" role="alert" class="compile-error">{{ failure }}</p>
      <LanguageDiagnostics v-if="serviceForGroup(choice) && (!bundle || hasTools(choice))" :key="choice" :group="choice"
        :active-language="activeLanguage" :diagnostics="diagnostics" />
      <LanguageSupport v-for="id in shownTools" :bundled="bundle?.tools.includes(id)" :key="id" :group="id" :projects="projects" :locked="!!busy"
        @pending="pending => busy = pending ? 'support' : ''" />
      <slot v-if="choice === 'cpp'" />
      <LanguageTools v-if="toolchains[choice]" :group="choice" />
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
.language-detail header { margin-bottom: 17px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.language-detail header h3 { margin: 0; font-size: 17px; color: var(--title); }
.language-builtin { padding: 2px 7px; border-radius: 5px; background: var(--selected); font-size: 11px; color: var(--accent-text); }
.language-toggle, .package-current { display: inline-flex; flex-shrink: 0; align-items: center; gap: 8px; font-size: 12px; }
.language-toggle { margin-left: auto; }
.package-current { color: var(--accent-text); padding-right: 5px; }
.language-ext { white-space: pre-wrap; color: var(--muted); font-size: 12px; }
.support-features { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--accent-text); }
.package-summary { margin: 7px 0 0; overflow-wrap: anywhere; color: var(--muted); font-size: 12px; }
.package-box h4 { display: flex; gap: 6px 12px; flex-wrap: wrap; overflow-wrap: anywhere; align-items: center; justify-content: space-between; margin: 0; color: var(--title); font-size: 14px; }
.package-box h4 span { font-weight: 400; color: var(--muted); font-size: 12px; }
.package-box .compile-actions { margin-top: 12px; }
@media (max-width: 880px) {
  .language-detail { padding: 14px; }
  .language-list button { font-size: 12px; }
}
</style>
