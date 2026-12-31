<script setup>
import { enabled, hasGrammar, languageInstalled, languageState, serviceEnabled, rustHints, rustChecks, useTomlSchema } from './languagePackages.js'
import { isLocalLanguage, usesWorker, analysisLimit, limitMessage, servicePackage, languageOf, languageGroup, languages, toolchains, bundleFor, modeCatalog, serviceFor, supportCatalog, policyGeneration } from '../desktop/languages.ts'
import {
  ref,
  computed,
  provide,
  shallowReactive,
  shallowRef,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount,
  markRaw,
  defineAsyncComponent,
} from 'vue'
import {
  Files,
  Search,
  Settings,
  FolderOpen,
  FilePlus2,
  FileText,
  Folder,
  ShieldCheck,
  ShieldAlert,
  ChevronDown,
  ChevronRight,
  X,
  Minus,
  Square,
  Bell,
  Check,
  Sun,
  Moon,
  Monitor,
  PanelsTopLeft,
  Columns2,
  Table2,
  Eye,
  Terminal as TerminalIcon,
  GitBranch,
  CircleAlert,
  Info,
  TriangleAlert,
} from '@lucide/vue'
import { visiblePacket } from './diagnosticLevels.js'
import IarTargetPrompt from './IarTargetPrompt.vue'
import CommandPicker from './CommandPicker.vue'
import WorkbenchDialog from './WorkbenchDialog.vue'
import CppRenameDialog from './CppRenameDialog.vue'
import { Text } from '@codemirror/state'
import { checkedTextEdits, offsetAt } from './editorTextEdits.js'
import { defaultIndentation, detectIndentation, indentationLabel, readIndentationOverrides } from './fileIndentation.js'
import WorkbenchNotifications from './WorkbenchNotifications.vue'
import { errorText, operationFailure } from './noticeMessage.js'
import EditorNavigation from './EditorNavigation.vue'
import GitBlame from './GitBlame.vue'
import MarkdownLayout from './MarkdownLayout.vue'
import {
  editorFonts,
  fontWheel,
  interfaceFonts,
  iconThemes,
  panelSides,
  useStoredChoice,
  useProjectCompileDatabases,
} from './workbenchPreferences.js'
import { editorCommands } from './editorCommandList.js'
import { gitProblem, useGitWorkspace } from './gitWorkspace.js'
import flintMark from './chert-flint.svg'
import { author, version, productName } from '../package.json'
import FileTree from './FileTree.vue'
import ProblemsPanel from './ProblemsPanel.vue'
import AgentIcon from './AgentIcon.vue'
import ProjectSearch from './ProjectSearch.vue'
import DocumentTabs from './DocumentTabs.vue'
import EditorGroupLayout from './EditorGroupLayout.vue'
import ResizableSidebar from './ResizableSidebar.vue'
import { useEditorGroups } from './editorGroups.js'
import { useLanguageAnalysis, useDocumentDiagnostics } from './useClangdTokens.js'
import { owningRoot, workspacePathLabel, pathKey, within } from './workspacePaths.js'
import { fileBadge, fileGlyphAppearance } from './fileIcons.js'
import { archiveDrafts, restoreDrafts } from './assistantDrafts.js'
const loadEditor = () => import('./EditorPane.vue')
const CodePane = defineAsyncComponent(loadEditor)
const MarkdownPreview = defineAsyncComponent(() => import('./MarkdownPreview.vue'))
const FirmwarePreview = defineAsyncComponent(() => import('./FirmwarePreview.vue'))
const firmwareViews = new Map()
const PdfPreview = defineAsyncComponent(() => import('./PdfPreview.vue'))
const pdfViews = new Map()
const TablePreview = defineAsyncComponent(() => import('./TablePreview.vue'))
const tableViews = new Map()
const ImagePreview = defineAsyncComponent(() => import('./ImagePreview.vue'))
const ProjectSnippets = defineAsyncComponent(() => import('./ProjectSnippets.vue'))
const TerminalPanel = defineAsyncComponent(() => import('./TerminalPanel.vue'))
const AssistantPanel = defineAsyncComponent(() => import('./AssistantPanel.vue'))
const AgentReview = defineAsyncComponent(() => import('./AgentReview.vue'))
const assistantEnabled = ref(false)
const assistantOpen = ref(false)
const assistantPanel = ref(null)
const assistantReference = shallowRef(null)
const keepAssistant = ref(false)
const assistantCache = {
  drafts:shallowReactive(new Map()), resume:null,
  unread:shallowReactive(new Map()),
  identity:(root, agent, key) => JSON.stringify([root,agent,key]),
}
const assistantStatus = ref('')
const assistantResult = ref(null)
function assistantFinished(root) {
  if (!assistantOpen.value && assistantEnabled.value && trustedRoots.value.includes(root)) assistantResult.value = root
}
const assistantUnread = computed(() => [...assistantCache.unread.values()].at(-1))
let releasePanel
watch([assistantOpen, assistantStatus], ([visible, status]) => {
  clearTimeout(releasePanel)
  if (visible) {
    assistantResult.value = null
    keepAssistant.value = true
  } else if (!status && assistantEnabled.value && keepAssistant.value) {
    releasePanel = setTimeout(() => {
      if (assistantPanel.value?.prepareRelease()) keepAssistant.value = false
    }, 30000)
  }
})

function assistantNotice({ root, key, agent, title, state, requestId }) {
  if (!assistantEnabled.value || !trustedRoots.value.includes(root)) return
  if (key && state !== '待审批' && state !== '队列已暂停') {
    const unread = assistantCache.unread
    const identity = assistantCache.identity(root,agent,key)
    unread.delete(identity)
    unread.set(identity, {root,agent,key,state})
    if (unread.size > 64) unread.delete(unread.keys().next().value)
  }
  const id = notify({
    tone: ['任务失败','任务中断'].includes(state) ? 'warning' : 'info',
    title:'Chert Agent · ' + state, description:title,
    actions:[{label:'查看任务', run:async () => {
      removeNotification(id)
      notificationsOpen.value = false
      if (!assistantEnabled.value || !trustedRoots.value.includes(root)) return
      assistantOpen.value = true
      await nextTick()
      await assistantPanel.value?.visit({root, key, agent, requestId})
    }}],
  })
}
let stopAssistantSettings

function toggleAssistant() {
  if (assistantOpen.value) assistantPanel.value?.hide()
  else if (restricted.value) safe(async () => {
    if (await allowTools(currentProject.value)) assistantOpen.value = true
  })
  else assistantOpen.value = true
}

const terminalVisible = ref(false)
const terminalOpened = ref(false)
const terminalTrigger = ref(null)
const problemsOpen = ref(false)
const problemsPanel = ref(null)
const problemsTrigger = ref(null)

function toggleProblems() {
  problemsOpen.value = !problemsOpen.value
  if (problemsOpen.value) {
    terminalVisible.value = false
    nextTick(() => problemsPanel.value?.focus())
  } else nextTick(() => pane.value ? pane.value.focus() : problemsTrigger.value?.focus())
}

function toggleTerminal() {
  if (!terminalVisible.value && restricted.value) {
    safe(async () => { if (await allowTools(currentProject.value) && !terminalVisible.value) toggleTerminal() })
    return
  }
  if (terminalVisible.value) {
    terminalVisible.value = false
    nextTick(() => pane.value ? pane.value.focus() : terminalTrigger.value?.focus())
  } else {
    problemsOpen.value = false
    terminalOpened.value = true
    terminalVisible.value = true
  }
}

const api = window.chert
const cppEnabled = computed(() => enabled('cpp'))
const roots = ref([])
const root = computed(() => roots.value[0] || ''),
  recent = ref([]),
  tabs = shallowReactive([])
const layout = useEditorGroups(tabs)
const { groups: editorGroups, focused: focusedGroup, focusedId, byId } = layout
const activeId = computed(() => focusedGroup.value.activeId)
const editors = shallowReactive(new Map())
const pane = computed(() => editors.get(focusedId.value))
const navigation = new Map()
const codeBack = shallowRef([])
const codeForward = shallowRef([])
let codeHistoryTask = Promise.resolve()
let lastHistoryInput
const fragmentRequest = shallowReactive({ current: null })
const fragmentView = ref(null)
const markdownActions = [
  { mode: 'split', label: 'Markdown 并排预览', icon: Columns2 },
  { mode: 'preview', label: 'Markdown 预览', icon: Eye },
]
const picker = ref(null)
const workbenchDialog = ref(null)
const pickerMode = ref('commands')
const cppRename = shallowRef(null)
const indentTarget = shallowRef(null)
const makeIndentation = { tabs: true, width: 4 }
const indentOverrides = shallowRef(readIndentationOverrides())
let cppEditRequest = 0
const pos = computed(() => focusedGroup.value.position)
const tabMenu = ref(null)
const codeMenu = shallowRef(null)
const switcher = ref(null)
const aboutDialog = ref(null)
const switchEntries = ref([])
const switchIndex = ref(0)
let releaseToSwitch = false
const sidebarRatio = ref(null)
const sidebar = ref('files'), menu = ref('')
const notifications = ref([])
const notificationsOpen = ref(false)
const notificationButton = ref(null)
const previewId = ref(null)
const lastReadNotice = ref(0)
const notificationPreview = computed(() => notifications.value.find((item) => item.id === previewId.value))
const unreadNotice = computed(() => notifications.value.some((item) => item.id > lastReadNotice.value))
let nextNoticeId = 0
const settingsDialog = shallowRef(null)
const settings = ref(null),
  searchPanel = ref(null)
const searchMode = ref('content')
const searchOptions = ref({
  include: '',
  exclude: '',
  view: 'list',
  filtersOpen: false,
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  respectIgnoreFiles: false,
})
const textQuery = ref(''),
  fileQuery = ref('')
const activeQuery = computed({
  get: () => (searchMode.value === 'file' ? fileQuery.value : textQuery.value),
  set: (value) => {
    if (searchMode.value === 'file') fileQuery.value = value
    else textQuery.value = value
  },
})
const searchDocuments = computed((previous) => {
  const documents = tabs
    .filter((tab) => tab.dirty && roots.value.some((folder) => inProject(tab.path, folder)))
    .map((tab) => ({ path: tab.path, doc: tab.state?.doc ?? tab.text }))
  if (
    previous?.length === documents.length &&
    documents.every(
      (item, index) => item.path === previous[index].path && item.doc === previous[index].doc,
    )
  )
    return previous
  return documents
})
const appearance = ref(localStorage.getItem('chert.theme') || 'system'),
  fontSize = ref(Math.max(10, Math.min(26, Number(localStorage.getItem('chert.font')) || 14)))
const themes = [
  { value: 'system', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
]
const currentTheme = computed(
  () => themes.find(({ value }) => value === appearance.value) ?? themes[0],
)
const themeTrigger = ref(null)
const showLineNumbers = ref(localStorage.getItem('chert.lines') !== 'false')
const wrapLines = ref(localStorage.getItem('chert.wrap') === 'true')
const showWhitespace = ref(localStorage.getItem('chert.whitespace') === 'true')
const showRuler = ref(localStorage.getItem('chert.ruler') === 'true')
const storedColumn = Number(localStorage.getItem('chert.rulerColumn'))
const rulerColumn = ref(
  Number.isInteger(storedColumn) && storedColumn >= 1 && storedColumn <= 1000 ? storedColumn : 80,
)
const vimMode = ref(localStorage.getItem('chert.vim') === 'true')
const showMinimap = ref(localStorage.getItem('chert.minimap') === 'true')
const cppHighlighting = ref(localStorage.getItem('chert.cppSyntaxHighlighting') !== 'false')
const dimInactiveCode = ref(localStorage.getItem('chert.dimInactiveCode') !== 'false')
watch(dimInactiveCode, value => localStorage.setItem('chert.dimInactiveCode', String(value)))
const typeHints = ref(localStorage.getItem('chert.typeHints') !== 'false')
const parameterHints = ref(localStorage.getItem('chert.parameterHints') !== 'false')
watch(typeHints, value => localStorage.setItem('chert.typeHints', String(value)))
watch(parameterHints, value => localStorage.setItem('chert.parameterHints', String(value)))
const showDiagnosticErrors = ref(localStorage.getItem('chert.diagnosticErrors') !== 'false')
const showDiagnosticWarnings = ref(localStorage.getItem('chert.diagnosticWarnings') !== 'false')
const showDiagnosticHints = ref(localStorage.getItem('chert.diagnosticHints') !== 'false')
const diagnosticVisibility = computed(() => [false, showDiagnosticErrors.value, showDiagnosticWarnings.value, showDiagnosticHints.value])
const showProjectTitle = ref(localStorage.getItem('chert.projectTitle') !== 'false')
const showStatusBar = ref(localStorage.getItem('chert.statusBar') !== 'false')
const editorFont = useStoredChoice('chert.editorFont', editorFonts)
const interfaceFont = useStoredChoice('chert.interfaceFont', interfaceFonts)
const iconTheme = useStoredChoice('chert.iconTheme', iconThemes)
const panelSide = useStoredChoice('chert.panelSide', panelSides)
const lineInput = ref(''),
  lineError = ref(''),
  lineBar = ref(false)
let pendingJump
const media = matchMedia('(prefers-color-scheme: dark)'),
  systemDark = ref(media.matches)
const dark = computed(() =>
  appearance.value === 'system' ? systemDark.value : appearance.value === 'dark',
)
provide(fileGlyphAppearance, iconTheme)
const active = computed(() => tabs.find((tab) => tab.id === activeId.value))
const decisions = shallowRef({})
const trustedRoots = computed(() => roots.value.filter(folder => decisions.value[folder] === true))
const currentProject = computed(() => owningRoot(active.value?.path, roots.value) || root.value)
const restricted = computed(() => !!currentProject.value && !trustedRoots.value.includes(currentProject.value))
const checkingTrust = ref(false)
let stopTrust

function updateTrust(next) {
  const previous = decisions.value
  decisions.value = next
  for (const project of roots.value) {
    if (!previous[project] || next[project] !== false) continue
    if (assistantPanel.value?.currentProject() === project) {
      if (assistantPanel.value.parkForTrust()) {
        assistantOpen.value = keepAssistant.value = false
        assistantStatus.value = ''
        assistantReference.value = null
      }
    }
    if (assistantResult.value === project) assistantResult.value = null
    for (const [id, entry] of assistantCache.unread) if (entry.root === project) assistantCache.unread.delete(id)
    if (currentProject.value === project) {
      terminalVisible.value = false
      if (sidebar.value === 'git') sidebar.value = 'files'
    }
  }
}

async function firstTrust() {
  if (checkingTrust.value || !roots.value.some(path => decisions.value[path] == null)) return
  checkingTrust.value = true
  try {
    const checked = new Set()
    while (true) {
      const folder = roots.value.find(path => decisions.value[path] == null && !checked.has(path))
      if (!folder) break
      checked.add(folder)
      await api.projectTrust(folder, 'first')
    }
  } finally {
    checkingTrust.value = false
  }
}

async function manageTrust(folder) {
  if (!folder || !roots.value.includes(folder)) return false
  return api.projectTrust(folder, trustedRoots.value.includes(folder) ? 'revoke' : 'enable')
}

async function allowTools(folder) {
  if (!folder || trustedRoots.value.includes(folder)) return true
  if (!roots.value.includes(folder)) return false
  return await api.projectTrust(folder, 'enable') && roots.value.includes(folder)
}

function servicesAllowed(path) {
  const project = path && owningRoot(path, roots.value)
  return !project || trustedRoots.value.includes(project)
}
const recentSearchFiles = shallowRef([])
watch(() => active.value?.path, (path) => {
  if (!path) return
  recentSearchFiles.value = [path, ...recentSearchFiles.value.filter(item => item !== path)].slice(0, 64)
})
const documentFor = (tab) => tab?.gitDiff ? tab.sourceDocument : tab
const activeDocument = computed(() => documentFor(active.value))
const showingImage = (tab) => !!tab?.image && !tab.imageSource
const nonText = (tab) => !!tab?.pdf || !!tab?.firmware || (!!tab?.image && tab.image !== 'SVG')
const isTable = tab => !!tab?.path && !tab.gitDiff && /\.(csv|tsv)$/i.test(tab.path)
const showingTable = group => isTable(byId(group.activeId)) && !group.views[group.activeId]?.tableSource
const previewOnly = (tab, group = focusedGroup.value) => !!tab?.pdf || !!tab?.firmware || showingImage(tab) ||
  (tab?.id === group.activeId && showingTable(group))
const GitPanel = defineAsyncComponent(() => import('./GitPanel.vue'))
const GitDiffView = defineAsyncComponent(() => import('./GitDiffView.vue'))
const GitConflictView = defineAsyncComponent(() => import('./GitConflictView.vue'))
const gitHistoryTarget = ref(null)
const gitPanel = ref(null)
const pendingMerge = ref('')
function mergeBranch() {
  sidebar.value = 'git'
  if (gitPanel.value) return gitPanel.value.openMerge()
  pendingMerge.value = gitDirectory.value
}
const resolvingConflict = ref(false)
const GitStatus = defineAsyncComponent(() => import('./GitStatus.vue'))
const requestGit = (...args) => api.git(...args)
const {
  selected: gitProject, directory: gitDirectory, result: gitResult, repository: gitRepository, repositoryFor: gitRepositoryFor,
  marks: gitMarks, ignored: gitIgnored, entriesFor: gitEntries, refresh: refreshGit, schedule: scheduleGit, run: executeGit,
  busy: gitBusy, error: gitFailure, feedback: gitFeedback,
  candidates: gitParents, chooseParent: chooseGitParent,
} = useGitWorkspace(trustedRoots, computed(() => active.value?.gitDiff?.directory || owningRoot(active.value?.path, roots.value)), requestGit, () => {
  treeRevision.value++
  for (const tab of tabs) syncFile(tab)
}, notify)
watch([gitPanel, sidebar, gitDirectory], ([panel, section, directory]) => {
  if (!pendingMerge.value) return
  if (section !== 'git' || directory !== pendingMerge.value) pendingMerge.value = ''
  else if (panel) {
    pendingMerge.value = ''
    safe(() => panel.openMerge())
  }
}, { flush: 'post' })
watch(gitFeedback, (feedback) => {
  if (feedback && !showStatusBar.value) notify({ tone: 'info', title: feedback })
})
const fileName = (path) => (path || '').split(/[\\/]/).pop() || path || ''
const textOf = (tab) => (tab.state ? tab.state.doc.toString() : tab.text)
const {
  projects: compileDatabases, select: saveCompileDatabase, selectIar: saveIarTarget,
} = useProjectCompileDatabases()
const iarProjects = shallowRef(new Map())
const dismissedIarPrompts = shallowRef(new Set())
const requestedIarPrompt = ref(null)
const iarRequests = new Map()
const iarRefreshTimers = new Map()
let iarGeneration = 0

function setIarState(project, value) {
  iarProjects.value = new Map(iarProjects.value).set(project, value)
}

async function refreshIar(project, reload = false) {
  if (!trustedRoots.value.includes(project) || (!cppEnabled.value && !assistantOpen.value)) return
  const request = Symbol()
  iarRequests.set(project, request)
  const current = () => iarRequests.get(project) === request && trustedRoots.value.includes(project)
  const previous = iarProjects.value.get(project)
  let targets = previous?.targets || []
  let selected = previous?.selected
  try {
    targets = await api.iarTargets(project)
    if (!current()) return
    if (!targets.length) {
      setIarState(project, null)
      if (previous?.database) await api.stopIndexing(project, previous.source)
      return
    }
    const saved = compileDatabases.value[pathKey(project)]
    const target = targets.find(item => item.id === saved?.iarTarget) ??
      (targets.length === 1 ? targets[0] : null)
    selected = target?.id
    if (!cppEnabled.value || saved?.selected || !target) {
      setIarState(project, { targets, selected })
      if (previous?.database) await api.stopIndexing(project, previous.source)
      return
    }
    if (previous?.selected !== selected || reload) {
      setIarState(project, { targets, selected, generating: true })
      if (previous?.database) await api.stopIndexing(project, previous.source)
    }
    if (!current()) return
    const generated = await api.generateIarDatabase(project, selected)
    if (!current()) return
    if (!reload && !previous?.error && previous?.revision === generated.revision && previous.database === generated.database)
      return
    const generation = ++iarGeneration
    const compilation = { database: generated.database, generation }
    const result = { targets, selected, generation, ...generated }
    setIarState(project, { ...result, index: { status: 'waiting' } })
    const indexing = () => cppEnabled.value && trustedRoots.value.includes(project) && iarProjects.value.get(project)?.generation === generation
    let index = await api.indexCompilation(project, generated.source, compilation)
    while (indexing()) {
      setIarState(project, { ...result, index })
      if (index.status === 'complete') break
      await new Promise(resolve => setTimeout(resolve, 1000))
      if (!indexing()) break
      index = await api.indexProgress(project, generated.source, compilation)
    }
  } catch (error) {
    if (current()) setIarState(project, {
      targets, selected, ...(iarProjects.value.get(project)?.database
        ? iarProjects.value.get(project)
        : {}),
      generating: false, error: errorText(error),
    })
  }
}

watch(roots, (projects, previous = []) => {
  for (const project of previous) {
    if (projects.includes(project)) continue
    for (const [key, entry] of assistantCache.drafts) if (entry.root === project) assistantCache.drafts.delete(key)
    if (assistantCache.resume?.root === project) assistantCache.resume = null
    if (assistantResult.value === project) assistantResult.value = null
    for (const [id, entry] of assistantCache.unread) if (entry.root === project) assistantCache.unread.delete(id)
  }
  if (sessionReady) safe(firstTrust)
})
watch(trustedRoots, (projects, previous) => {
  for (const project of previous) {
    if (projects.includes(project)) continue
    iarRequests.delete(project)
    clearTimeout(iarRefreshTimers.get(project))
    iarRefreshTimers.delete(project)
    const values = new Map(iarProjects.value)
    values.delete(project)
    iarProjects.value = values
  }
  for (const project of projects) {
    if (!previous.includes(project)) refreshIar(project)
  }
})

function selectIarCompilation(project, target) {
  dismissIarPrompt(project)
  saveIarTarget(project, target)
  refreshIar(project)
}
let stopLanguages
const compilationGeneration = ref(0)
watch(cppEnabled, active => {
  compilationGeneration.value++
  iarRequests.clear()
  iarProjects.value = new Map()
  if (active || assistantOpen.value) for (const project of roots.value) refreshIar(project, true)
}, { flush: 'sync' })
watch(assistantOpen, open => {
  if (open && !cppEnabled.value) for (const project of roots.value) refreshIar(project)
})
const iarCompilationOptions = computed((previous) => {
  const entries = [...iarProjects.value].flatMap(([project, value]) =>
    value?.database ? [[project, value.database, value.generation]] : [],
  )
  if (previous?.length === entries.length && entries.every((entry, index) =>
    entry.every((value, part) => value === previous[index][part]),
  )) return previous
  return entries
})
watch([roots, () => languageState.value.support?.rust?.enabled], ([projects, active]) => {
  for (const project of rustChecks) {
    if (!active || !projects.includes(project)) rustChecks.delete(project)
  }
})
const compilationChange = computed(() => [
  compileDatabases.value, compilationGeneration.value, iarCompilationOptions.value, cppEnabled.value, trustedRoots.value,
  ...rustChecks, ...roots.value.map(useTomlSchema),
  ...['toml', 'web', 'python', 'rust', 'html', 'css', 'vue', 'xml', 'jsonService', 'yaml'].map(group => languageState.value.support?.[group]?.generation),
])
const choosingDatabase = ref(null)
const compileDatabaseError = ref(null)
function compilationOptions(path, provider = serviceFor(languageOf(path))) {
  if (provider === 'taplo') {
    const tomlSchema = useTomlSchema(owningRoot(path, roots.value))
    return { generation: policyGeneration(languageState.value.support?.toml?.generation, tomlSchema), tomlSchema }
  }
  if (provider === 'rust-analyzer') {
    const cargoCheck = rustChecks.has(owningRoot(path, roots.value))
    return { generation: policyGeneration(languageState.value.support?.rust?.generation, cargoCheck), cargoCheck }
  }
  if (provider !== 'clangd') return { generation: languageState.value.support?.[servicePackage(languageGroup(languageOf(path)))]?.generation ?? 0 }
  const project = owningRoot(path, roots.value)
  const manual = project && compileDatabases.value[pathKey(project)]?.selected
  const iar = iarProjects.value.get(project)
  if (!manual && iar?.database) return { database: iar.database, generation: iar.generation }
  return { database: manual || undefined, generation: compilationGeneration.value }
}
function waitingForIar(project) {
  if (!project || compileDatabases.value[pathKey(project)]?.selected) return false
  // An absent entry is still being probed. Only null confirms normal clangd discovery is safe.
  const state = iarProjects.value.get(project)
  return state !== null && !state?.database
}
function availableProvider(path, language) {
  if (!path || !servicesAllowed(path) || !serviceEnabled(servicePackage(languageGroup(language)))) return
  const provider = serviceFor(language)
  if (provider === 'clangd' && waitingForIar(owningRoot(path, roots.value))) return
  return provider
}
const { records: allDiagnostics, revision: diagnosticRevision, releaseDocument, invalidatePreviews } = useDocumentDiagnostics(api, tabs, (path) => {
  const provider = availableProvider(path, languageOf(path))
  if (!provider) return null
  return { ...compilationOptions(path, provider), project: owningRoot(path, roots.value), provider }
})
const diagnostics = computed(() => {
  const visible = new Map()
  for (const [key, packet] of allDiagnostics.value) {
    const result = visiblePacket(packet, diagnosticVisibility.value)
    if (result) visible.set(key, result)
  }
  return visible
})
const problemGroups = computed(() => [...diagnostics.value.values()]
  .sort((left, right) => left.path.localeCompare(right.path))
  .map(({ path, items, revision, provider }) => ({
    path, items, revision, provider, canFix: items.some(item => currentDiagnostic(path, item)), name: fileName(path),
    directory: workspacePathLabel(path, roots.value).replace(/[/\\]?[^/\\]+$/, ''),
  })))
const problemCounts = computed(() => {
  let errors = 0, warnings = 0, hints = 0
  for (const { items } of problemGroups.value) {
    for (const item of items) {
      if (item.severity === 1) errors++
      else if (item.severity === 2) warnings++
      else hints++
    }
  }
  return { errors, warnings, hints }
})
const showDiagnostics = computed(() => showDiagnosticErrors.value || showDiagnosticWarnings.value || problemCounts.value.hints > 0)
const problemCountLabel = computed(() => [
  showDiagnosticErrors.value ? problemCounts.value.errors + ' 个错误' : '',
  showDiagnosticWarnings.value ? problemCounts.value.warnings + ' 个警告' : '',
  problemCounts.value.hints ? problemCounts.value.hints + ' 个提示' : '',
].filter(Boolean).join('，'))
const treeProblems = computed(() => {
  const counts = new Map()
  for (const { path, items } of problemGroups.value) {
    const root = owningRoot(path, roots.value)
    if (root === undefined) continue
    const rootKey = pathKey(root)
    const errors = items.filter(item => item.severity === 1).length
    const warnings = items.filter(item => item.severity === 2).length
    const hints = items.length - errors - warnings
    for (let key = pathKey(path); key !== rootKey; key = key.slice(0, key.lastIndexOf('/'))) {
      const previous = counts.get(key)
      const totalErrors = (previous?.errors ?? 0) + errors
      const totalWarnings = (previous?.warnings ?? 0) + warnings
      counts.set(key, {
        kind: totalErrors ? 'error' : totalWarnings ? 'warning' : 'hint',
        errors: totalErrors,
        warnings: totalWarnings,
        hints: (previous?.hints ?? 0) + hints,
      })
    }
  }
  return counts
})
const languageAnalysis = useLanguageAnalysis(
  cppHighlighting, roots, tabs, () => editorGroups.map((group) => documentFor(byId(group.activeId))),
  compilationChange, diagnosticRevision, documentProvider,
  (path, documents, files, method, revisions, dirty) =>
    api[method](path, documents, files, dirty ? { ...compilationOptions(path), dirty } : compilationOptions(path), revisions),
)
const activeSemantic = computed(() => languageAnalysis.value.get(activeDocument.value?.id))
function editorOptions(group, tab, comparing = false) {
  const semantic = languageAnalysis.value.get(tab.id)
  const analysis = semantic && tab.path ? allDiagnostics.value.get(pathKey(tab.path)) : undefined
  return {
    group, tab, dark: dark.value, focused: focusedId.value === group.id,
    definitionEnabled: !comparing && canNavigate(tab),
    tailwindEnabled: !comparing && servicesAllowed(tab?.path) && serviceEnabled('tailwind') && /\.(?:html?|vue|css|[jt]sx)$/i.test(tab?.path ?? '') &&
      hasGrammar(languageGroup(tab.language)) && enabled(languageGroup(tab.language)),
    cppAssistEnabled: !comparing && canUseLanguageService(tab) && !!serviceFor(tab.language, 'completion'),
    lineNumbers: showLineNumbers.value, wrap: wrapLines.value, showWhitespace: showWhitespace.value,
    showMinimap: !comparing && showMinimap.value, cppHighlighting: tab.language === 'rust' ? enabled('rust') : cppHighlighting.value,
    typeHints: !comparing && (tab.language === 'rust' ? rustHints.types : typeHints.value),
    parameterHints: !comparing && (tab.language === 'rust' ? rustHints.parameters : parameterHints.value),
    semantic, fontFamily: editorFont.value, fontSize: fontSize.value,
    dimInactiveCode: semantic?.provider !== 'clangd' || dimInactiveCode.value,
    inactiveRegions: analysis?.doc && analysis.doc === semantic.doc ? analysis.inactive : undefined,
    diagnostic: !comparing && tab.path ? diagnostics.value.get(pathKey(tab.path)) : undefined,
    diagnosticFixes: !comparing && canApplyLanguageEdit(tab, 'codeActions') ? requestDiagnosticFixes : undefined,
    indentation: comparing ? undefined : indentationFor(tab) ?? defaultIndentation,
    diagnosticOverview: showDiagnostics.value && !comparing && !!documentProvider(tab),
    showRuler: showRuler.value, rulerColumn: rulerColumn.value, vimMode: vimMode.value,
  }
}
function editorChanged(tab) {
  layout.keep(tab.id)
  scheduleSession()
}
function visibleMissingHeaders(analysis) {
  const headers = analysis?.compilation?.missingHeaders
  if (!headers?.length) return []
  const items = diagnostics.value.get(pathKey(analysis.path))?.items
  return headers.filter(header => items?.some(item => item.line === header.line && item.message === header.message))
}
const compileProjects = computed(() => trustedRoots.value.map((project) => {
  const saved = compileDatabases.value[pathKey(project)]
  const iar = iarProjects.value.get(project)
  const belongs = (entry) => entry?.provider === 'clangd' && owningRoot(entry.path, roots.value) === project
  const analysis = belongs(activeSemantic.value)
    ? activeSemantic.value
    : [...languageAnalysis.value.values()].findLast(belongs)
  return {
    root: project,
    name: fileName(project),
    selected: saved?.selected ?? null,
    iar,
    known: [...new Map(
      [...(saved?.known ?? []), ...(analysis?.compilation?.files ?? [])]
        .filter((path) => fileName(path) === 'compile_commands.json' && pathKey(path) !== pathKey(iar?.database ?? ''))
        .map((path) => [pathKey(path), path]),
    ).values()],
    compilation: analysis?.compilation,
    analyzedFile: analysis?.path,
    missingHeaders: visibleMissingHeaders(analysis),
    error: (compileDatabaseError.value?.root === project && compileDatabaseError.value.detail) ||
      analysis?.error,
  }
}))
const pendingIarProjects = computed(() => compileProjects.value.filter(project =>
  cppEnabled.value &&
  !project.selected && !project.iar?.selected && project.iar?.targets.length > 1,
))
const iarPrompt = computed(() => checkingTrust.value ? undefined :
  pendingIarProjects.value.find(project => project.root === requestedIarPrompt.value) ??
  pendingIarProjects.value.find(project => !dismissedIarPrompts.value.has(project.root)),
)
const iarStatusProject = computed(() => {
  const document = activeDocument.value
  const project = document?.path ? owningRoot(document.path, roots.value) : root.value
  return pendingIarProjects.value.find(item => item.root === project) ??
    (document ? undefined : pendingIarProjects.value[0])
})
function dismissIarPrompt(project) {
  dismissedIarPrompts.value = new Set([...dismissedIarPrompts.value, project])
  if (requestedIarPrompt.value === project) requestedIarPrompt.value = null
}
function openCompilationStatus(event) {
  if (compileStatus.value?.group) return openSettings(event.currentTarget, 'languages')
  if (!iarStatusProject.value) return showCppSettings(event)
  requestedIarPrompt.value = iarStatusProject.value.root
}
const compileStatus = computed(() => {
  if (restricted.value) return null
  const group = languageGroup(activeDocument.value?.language)
  const pack = isLocalLanguage(group) ? { name: 'Tree-sitter' } : supportCatalog[servicePackage(group)]
  if (pack && documentProvider(activeDocument.value)) {
    const error = activeSemantic.value?.error
    const label = group === 'web' ? 'TypeScript' : pack.name
    if (error) {
      const language = activeDocument.value.language
      const paused = usesWorker(language) && error === limitMessage(language)
      return { group, label: label + (paused ? ' · 已暂停' : ' 不可用'), title: error, warning: true }
    }
    const schema = activeSemantic.value?.schema
    if (schema) return { group, label: schema.label, title: schema.detail, warning: schema.warning }
    const ready = usesWorker(group) ? ' 就绪' : ' 已连接'
    if (group === 'vue' && serviceEnabled('vueTypes') && activeSemantic.value)
      return { group, label: 'Vue · TS 就绪', title: 'Vue Language Tools · 查看语言工具' }
    return { group, label: label + (activeSemantic.value ? ready : ' 启动中'), title: '查看语言工具' }
  }
  if (!cppEnabled.value) return null
  if (iarStatusProject.value)
    return { label: '选择 IAR 构建配置', title: '选择用于 C/C++ 分析的 IAR 构建配置。' }
  if (serviceFor(activeDocument.value?.language) !== 'clangd') return null
  const project = owningRoot(activeDocument.value?.path, roots.value)
  const iar = iarProjects.value.get(project)
  if (waitingForIar(project)) {
    if (iar?.error) return { label: 'IAR 配置不可用', title: iar.error, warning: true }
    return iar?.generating
      ? { label: '正在生成 IAR 编译数据库', title: 'Chert 正在读取此构建配置的编译参数。' }
      : { label: '正在检测工程配置', title: '正在检查 C/C++ 工程配置。' }
  }
  const entry = activeSemantic.value
  if (!entry) return canNavigate(activeDocument.value)
    ? { label: '正在分析 C/C++', title: 'clangd 正在检查此文件的编译配置。' }
    : null
  if (entry.error) return { label: 'clangd 不可用', title: entry.error, warning: true }
  const { status, files, inferredFrom } = entry.compilation ?? {}
  if (inferredFrom && /\.(?:c|cc|cpp|cxx|c\+\+)$/i.test(entry.path))
    return {
      label: '当前文件使用推断参数',
      title: 'clangd 借用了此文件的编译参数：' + inferredFrom,
      warning: true,
    }
  if (status === 'loaded' && files?.length) {
    const folder = files[0].replaceAll('\\', '/').split('/').at(-2)
    return {
      label: files.length === 1 ? '编译数据库 · ' + (folder || fileName(files[0])) : '已加载 ' + files.length + ' 份编译配置',
      title: files.join('\n'),
    }
  }
  if (status === 'fallback')
    return {
      label: '编译数据库未找到',
      title: 'clangd 正在使用默认编译参数。可在工作台设置的「语言工具 → C/C++」页面选择工程的编译数据库。',
      warning: true,
    }
  return { label: 'clangd 已连接', title: '暂未确认数据库路径。' }
})
const missingHeaders = computed(() => visibleMissingHeaders(activeSemantic.value))
const missingHeaderTitle = computed(() =>
  missingHeaders.value.map(({ line, message }) => '第 ' + (line + 1) + ' 行 · ' + message).join('\n'),
)
function showCppSettings(event) {
  openSettings(event.currentTarget, 'cpp')
}
function reloadCompileDatabase(project) {
  compileDatabaseError.value = null
  compilationGeneration.value += 1
  if (project) refreshIar(project, true)
}
function setCompileDatabase(project, file) {
  saveCompileDatabase(project, file)
  reloadCompileDatabase(project)
}
async function browseCompileDatabase(project) {
  if (choosingDatabase.value) return
  choosingDatabase.value = project
  compileDatabaseError.value = null
  try {
    const path = await api.chooseCompileDatabase(
      project, compileDatabases.value[pathKey(project)]?.selected ?? undefined,
    )
    if (path && roots.value.includes(project)) setCompileDatabase(project, path)
  } catch (error) {
    const detail = String(error?.message ?? error)
      .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    compileDatabaseError.value = { root: project, detail }
  } finally {
    choosingDatabase.value = null
  }
}

const treeRevision = ref(0)
const autoSave = ref(localStorage.getItem('chert.autoSave') === 'true')
function formatOnSave(tab) {
  const group = languageGroup(tab.language)
  if (group === 'cpp') return cppFormatOnSave.value
  return ['web', 'python', 'rust', 'html', 'css', 'vue', 'xml', 'toml', 'yaml'].includes(group) && localStorage.getItem('chert.formatOnSave.' + group) === 'true'
}
const cppFormatOnSave = ref(localStorage.getItem('chert.cppFormatOnSave') === 'true')
const treeMutation = ref(false)
const applyingRootRemoval = ref(false)
const rootRemovalPending = ref(false)
const fileClipboard = ref(null)
const checking = new Set()
let stopCodeHistory,
  stopWatching,
  stopWorkbenchDialog,
  watchOutside,
  saveTimer,
  nextTabId = 0
let untitled = 0,
  navGeneration = 0,
  definitionRequest = 0
let previewTimeout
function notify(notice) {
  const latest = notifications.value[0]
  if (latest && previewId.value === latest.id &&
    latest.title === notice.title && latest.description === notice.description && latest.detail === notice.detail) return
  const id = ++nextNoticeId
  notifications.value = [{ ...notice, id }, ...notifications.value].slice(0, 30)
  if (notificationsOpen.value) lastReadNotice.value = id
  else {
    previewId.value = id
    clearTimeout(previewTimeout)
    previewTimeout = setTimeout(() => {
      if (previewId.value === id) previewId.value = null
    }, 3000)
  }
  return id
}

function removeNotification(id) {
  notifications.value = notifications.value.filter((notice) => notice.id !== id)
  if (previewId.value === id) hideNotification()
}

const gitOffers = new Map()
function useParentRepository(folder, parentRoot, use) {
  if (gitBusy.value) return
  const notice = gitOffers.get(folder)
  if (notice?.id) removeNotification(notice.id)
  gitOffers.set(folder, { parentRoot })
  safe(() => chooseGitParent(folder, parentRoot, use))
}
watch([gitParents, roots, iarPrompt, sidebar, gitDirectory], ([candidates, folders, prompt, panel, current]) => {
  for (const [folder, offer] of gitOffers) {
    if (!folders.includes(folder) || (offer.id && !candidates.has(folder)) ||
        (candidates.has(folder) && candidates.get(folder) !== offer.parentRoot)) {
      if (offer.id) removeNotification(offer.id)
      gitOffers.delete(folder)
    } else if (offer.id === previewId.value && panel === 'git' && folder === current) {
      hideNotification()
    }
  }
  if (prompt) return
  for (const [folder, parentRoot] of candidates) {
    if (gitOffers.has(folder) || !folders.includes(folder)) continue
    const offer = { parentRoot }
    gitOffers.set(folder, offer)
    if (panel === 'git' && folder === current) continue
    offer.id = notify({
      tone: 'info', title: '为 ' + fileName(folder) + ' 使用父目录 Git 仓库？',
      description: parentRoot,
      actions: [
        { label: '使用整个仓库', run: () => useParentRepository(folder, parentRoot, true) },
        { label: '暂不使用', run: () => removeNotification(offer.id) },
      ],
    })
  }
})

const offeredLanguages = new Set()
watch(() => activeDocument.value?.language, language => {
  if (!language) return
  const group = languageGroup(language)
  const bundle = bundleFor(group)
  if ((!bundle && !Object.hasOwn(modeCatalog, group)) || offeredLanguages.has(group)) return
  const preference = 'chert.ignoreSyntaxOffer.' + group
  offeredLanguages.add(group)
  if (languageInstalled(group) || localStorage.getItem(preference)) return
  const label = (toolchains[group]?.label ?? languages[language].label) + (bundle ? ' 语言包' : ' 语法包')
  const dismiss = () => removeNotification(id)
  const install = async () => {
    dismiss()
    if (languageInstalled(group)) return
    try {
      await api.changeLanguage(group, 'install')
      notify({ tone: 'info', title: label + '已安装' })
    } catch (error) { notify(operationFailure(error, label + '安装失败')) }
  }
  const id = notify({
    offeredLanguage: group, tone: 'info', title: '安装 ' + label + '？',
    actions: [
      { label: '安装', run: install },
      { label: '稍后', run: dismiss },
      { label: '不再提示', run: () => { localStorage.setItem(preference, 'true'); dismiss() } },
    ],
  })
})
watch(languageState, () => {
  for (const item of notifications.value) {
    if (item.offeredLanguage && languageInstalled(item.offeredLanguage)) removeNotification(item.id)
  }
})

function clearNotifications() {
  notifications.value = []
  hideNotification()
}

function hideNotification() {
  lastReadNotice.value = Math.max(lastReadNotice.value, previewId.value ?? 0)
  previewId.value = null
}

function toggleNotifications() {
  notificationsOpen.value = !notificationsOpen.value
  if (notificationsOpen.value) {
    lastReadNotice.value = nextNoticeId
    hideNotification()
    nextTick(() => document.getElementById('workbench-notifications')?.focus())
  } else notificationButton.value?.focus()
}

function fail(error) {
  notify(operationFailure(error))
}
function safe(action) {
  menu.value = ''
  Promise.resolve().then(action).catch(fail)
}
function focusGroup(group) {
  if (focusedId.value === group.id) return
  ++navGeneration
  pendingJump = null
  lineBar.value = false
  focusedId.value = group.id
  if (group.activeId) layout.select(group, group.activeId)
}
function tabLabel(tab) {
  return tab.path && tabs.some((other) => other !== tab && other.name === tab.name)
    ? workspacePathLabel(tab.path, roots.value)
    : tab.name
}
function retire(tab, replaced = false) {
  if (!tab || editorGroups.some((group) => group.ids.includes(tab.id)) ||
    tabs.some((candidate) => candidate.sourceDocument === tab)) return
  const index = tabs.indexOf(tab)
  if (index >= 0) {
    if (tab.path && !tab.gitDiff) releaseDocument(tab, replaced)
    tabs.splice(index, 1)
  }
  layout.recentIds.value = layout.recentIds.value.filter((id) => id !== tab.id)
  if (tab.sourceDocument) return retire(tab.sourceDocument)
  if (tab.path) return api.closeFile(tab.path)
}
function activate(tab, group = focusedGroup.value, preview = false) {
  if (tab.id !== group.activeId) group.markdownLocation = null
  ++navGeneration
  pendingJump = null
  lineBar.value = false
  const previous = layout.open(group, tab, preview)
  if (previous) Promise.resolve(retire(byId(previous), true)).catch(fail)
  nextTick(() => {
    if (group.activeId !== tab.id || focusedId.value !== group.id) return
    if (tab.gitDiff) {
      const editor = editors.get(group.id)
      if (editor) editor.focus()
      else document.getElementById('editor-group-' + group.id)?.querySelector('.git-diff')?.focus()
    } else if (previewOnly(tab, group)) {
      document.getElementById('editor-group-' + group.id)?.querySelector('.tab-current button')?.focus()
    } else if (markdownMode(group) === 'preview') {
      document
        .getElementById('editor-group-' + group.id)
        ?.querySelector('.markdown-tools button[aria-pressed="true"]')
        ?.focus()
    } else editors.get(group.id)?.focus()
  })
}
function splitEditor() {
  layout.split()
  lineBar.value = false
  pendingJump = null
}
function pinTab(group, tab) {
  if (!tab) return
  layout.pin(group, tab.id)
}
const tabMenuRows = computed(() => {
  const context = tabMenu.value
  if (!context) return []
  const { group, tab } = context
  const entries = layout.visible(group)
  const others = entries.filter((item) => item !== tab && !group.pinned.includes(item.id))
  const index = entries.indexOf(tab)
  const right = entries.slice(index + 1).filter((item) => !group.pinned.includes(item.id))
  const saved = entries.filter((item) => !item.dirty && !group.pinned.includes(item.id))
  const groupAction = (label, targets) => ({
    label,
    disabled: !targets.length || targets.some((item) => item.saving),
    action: () => closeTabs(targets.map((item) => [group, item])),
  })
  return [
    {
      label: group.pinned.includes(tab.id) ? '取消固定标签' : '固定标签',
      action: () => pinTab(group, tab),
    },
    ...(group.preview === tab.id ? [{ label: '保留标签', action: () => layout.keep(tab.id) }] : []),
    {
      label: '向右拆分编辑器',
      action: () => {
        activate(tab, group)
        splitEditor()
      },
    },
    { ...groupAction('关闭标签', [tab]), divider: true },
    groupAction('关闭其他标签', others),
    groupAction('关闭右侧标签', right),
    groupAction('关闭已保存的标签', saved),
    ...(editorGroups.length > 1 ? [groupAction('关闭本组全部标签', entries)] : []),
    {
      label: '关闭全部标签',
      disabled: tabs.some((item) => item.saving),
      action: () => closeTabs(editorGroups.flatMap((member) =>
        layout.visible(member).map((item) => [member, item]),
      )),
    },
  ]
})

function showTabMenu(event, group, tab) {
  focusGroup(group)
  const keyboard = event.type === 'keydown'
  const anchor = event.currentTarget.getBoundingClientRect()
  const context = {
    group,
    tab,
    anchor: event.currentTarget,
    x: keyboard ? anchor.left : event.clientX,
    y: keyboard ? anchor.bottom : event.clientY,
  }
  tabMenu.value = context
  nextTick(() => {
    const popup = document.querySelector('.editor-tab-menu')
    if (!popup || tabMenu.value?.tab !== tab) return
    popup.style.left = Math.max(4, Math.min(context.x, innerWidth - popup.offsetWidth - 4)) + 'px'
    popup.style.top = Math.max(4, Math.min(context.y, innerHeight - popup.offsetHeight - 4)) + 'px'
    popup.querySelector('button:not(:disabled)')?.focus()
  })
}
function runTabMenu(action) {
  if (!tabMenu.value) return
  tabMenu.value = null
  safe(action)
}
function tabMenuKey(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = [...event.currentTarget.querySelectorAll('button:not(:disabled)')]
  const current = items.indexOf(document.activeElement)
  const next = { Home: 0, End: items.length - 1 }[event.key] ??
    ((current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
  event.preventDefault()
  event.stopPropagation()
  items[next]?.focus()
}
function showCodeMenu(event, view, group, blameTab) {
  if (!(event.target instanceof Element) || !event.target.closest('.cm-content, .cm-scroller')) return
  focusGroup(group)
  menu.value = ''
  tabMenu.value = null
  const keyboard = event.type === 'keydown' || (!event.clientX && !event.clientY)
  const selection = view.state.selection
  const position = keyboard ? selection.main.head : view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
  if (!keyboard && position !== null &&
      !selection.ranges.some((range) => !range.empty && range.from <= position && position <= range.to))
    view.dispatch({ selection: { anchor: position } })
  const bounds = view.coordsAtPos(view.state.selection.main.head) || view.dom.getBoundingClientRect()
  const context = {
    view, group, blameTab, position,
    x: keyboard ? bounds.left : event.clientX,
    y: keyboard ? bounds.bottom : event.clientY,
  }
  codeMenu.value = context
  nextTick(() => {
    const popup = document.querySelector('.editor-code-menu')
    if (!popup || codeMenu.value !== context) return
    popup.style.left = Math.max(4, Math.min(context.x, innerWidth - popup.offsetWidth - 4)) + 'px'
    popup.style.top = Math.max(4, Math.min(context.y, innerHeight - popup.offsetHeight - 4)) + 'px'
    popup.querySelector('button:not(:disabled)')?.focus()
  })
}

async function editorClipboard(view, action) {
  const { doc, selection } = view.state
  const current = () => view.dom.isConnected && !view.state.readOnly &&
    view.state.doc === doc && view.state.selection.eq(selection)
  if (action === 'paste') {
    const contents = await api.readClipboardText()
    if (contents && current())
      view.dispatch({ ...view.state.replaceSelection(contents), scrollIntoView: true, userEvent: 'input.paste' })
  } else {
    const contents = selection.ranges.filter((range) => !range.empty)
      .map(({ from, to }) => doc.sliceString(from, to)).join(view.state.lineBreak)
    if (!contents) return
    await api.writeClipboardText(contents)
    if (action === 'cut' && current())
      view.dispatch({ ...view.state.replaceSelection(''), scrollIntoView: true, userEvent: 'delete.cut' })
  }
}

const codeMenuRows = computed(() => {
  const context = codeMenu.value
  if (!context) return []
  const { view, group, blameTab, position } = context
  const readOnly = view.state.readOnly
  const empty = view.state.selection.ranges.every((range) => range.empty)
  const editor = editors.get(group.id)
  const items = [
    { label: '撤销', shortcut: 'Ctrl+Z', disabled: readOnly, action: () => editor?.undo() },
    { label: '重做', shortcut: 'Ctrl+Shift+Z', disabled: readOnly, action: () => editor?.redo() },
    { label: '剪切', shortcut: 'Ctrl+X', divider: true, disabled: readOnly || empty, action: () => editorClipboard(view, 'cut') },
    { label: '复制', shortcut: 'Ctrl+C', disabled: empty, action: () => editorClipboard(view, 'copy') },
    { label: '粘贴', shortcut: 'Ctrl+V', disabled: readOnly, action: () => editorClipboard(view, 'paste') },
    { label: '全选', shortcut: 'Ctrl+A', action: () => view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } }) },
    { label: '文件内查找', shortcut: 'Ctrl+F', divider: true, action: async () => {
      const { openSearchPanel } = await import('@codemirror/search')
      if (view.dom.isConnected) openSearchPanel(view)
    } },
  ]
  if (assistantEnabled.value && !empty) {
    const tab = blameTab || documentFor(byId(group.activeId)) || byId(group.activeId)
    const project = tab?.path && owningRoot(tab.path, roots.value)
    if (project && trustedRoots.value.includes(project)) items.push({
      label: '添加到 Chert Agent', divider: true, action: async () => {
        const { selection, doc } = view.state
        const selected = selection.ranges.filter(range => !range.empty)
        if (!selected.length) return
        if (selected.length > 8 || selected.some(range => range.to - range.from > 24000))
          throw Error('请最多选择 8 个片段，每段不超过 24000 个字符。')
        const path = tab.path
        const { projectSelection } = await import('./assistantAttachments.js')
        if (!assistantEnabled.value || !trustedRoots.value.includes(project)) return
        assistantReference.value = { project, items:selected.map(({ from,to }) => projectSelection(project,path,doc,from,to)) }
        assistantOpen.value = true
      },
    })
  }
  if (blameTab) {
    const symbolPosition = position == null ? pos.value : (() => {
      const row = view.state.doc.lineAt(position)
      return { line: row.number, column: position - row.from + 1 }
    })()
    items.push(
      { label: '跳转到定义', shortcut: 'F12', disabled: !canNavigate(blameTab), action: () => definition(symbolPosition, undefined, group, blameTab) },
      { label: '跳转到实现', shortcut: 'Alt+F12', disabled: !canNavigate(blameTab, 'implementation'), action: () => implementation(symbolPosition, group, blameTab) },
      { label: '查找引用…', shortcut: 'Shift+F12', disabled: !canNavigate(blameTab, 'references'), action: () => showReferences(symbolPosition, group, blameTab) },
    )
    if (!readOnly && serviceFor(blameTab.language, 'renameSymbol')) items.push({
      label: '重命名符号…', shortcut: 'F2', disabled: !canRename(blameTab), action: () => renameCpp(symbolPosition),
    })
    if (!readOnly && canFormatDocument(blameTab)) items.push(
      { label: '格式化文档', shortcut: 'Ctrl+Alt+L', action: () => formatDocument(blameTab) },
    )
    if (blameRepository(blameTab)) items.push({
      label: '查看提交信息', divider: true, action: () => {
        if (position !== null && view.state.selection.main.head !== position)
          view.dispatch({ selection: { anchor: position } })
        group.blamePoint = { x: context.x, y: context.y }
        group.blameTabId = blameTab.id
      },
    })
  }
  return items
})

function closeCodeMenu(action) {
  const context = codeMenu.value
  codeMenu.value = null
  if (!context || !context.view.dom.isConnected) return
  context.view.focus()
  if (action) safe(action)
}

function openSwitcher(cycle = 0) {
  if (!tabs.length) return
  if (!switcher.value.open) {
    const ordered = [
      ...new Set([activeId.value, ...layout.recentIds.value, ...tabs.map((tab) => tab.id)]),
    ]
    switchEntries.value = ordered.filter((id) => byId(id))
    switchIndex.value = 0
    releaseToSwitch = !!cycle
    switcher.value.showModal()
    switcher.value.focus()
  }
  if (cycle) moveSwitch(cycle)
}
function moveSwitch(step) {
  const count = switchEntries.value.length
  if (!count) return
  switchIndex.value = (switchIndex.value + step + count) % count
  nextTick(() =>
    switcher.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }),
  )
}
function pickSwitch(id = switchEntries.value[switchIndex.value]) {
  switcher.value?.close()
  const tab = byId(id)
  if (!tab) return
  const group = [focusedGroup.value, ...editorGroups].find((group) => group.ids.includes(id))
  if (group) {
    layout.select(group, id)
    nextTick(() => editors.get(group.id)?.focus())
  }
}
function switchKeyUp(event) {
  if (releaseToSwitch && switcher.value?.open && ['Control', 'Meta'].includes(event.key))
    pickSwitch()
}
function place(tab, line, column, match, viewport) {
  if (activeId.value !== tab.id || nonText(tab)) return
  if (tab.image === 'SVG') tab.imageSource = true
  if (showingTable(focusedGroup.value)) setTableSource(focusedGroup.value, true)
  if (markdownMode(focusedGroup.value) === 'preview') setMarkdownMode(focusedGroup.value, 'split')
  pendingJump = { id: tab.id, line, column, match, viewport }
  nextTick(flushJump)
}
function flushJump() {
  if (!pane.value || pendingJump?.id !== activeId.value) return
  const point = pendingJump
  pendingJump = null
  if (point.replace) pane.value.replace()
  else pane.value.jump(point.line, point.column, point.match, point.viewport)
}
watch([activeId, focusedId], async () => {
  await nextTick()
  document
    .querySelector('.editor-group[data-active="true"] .documents .tab-current')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
})
watch(pane, flushJump, { flush: 'post' })
function showLineBar() {
  if (active.value?.pdf) return pdfViews.get(focusedId.value)?.jump()
  if (showingTable(focusedGroup.value)) return tableViews.get(focusedId.value)?.jump()
  if (active.value?.firmware) return firmwareViews.get(focusedId.value)?.jump()
  if (!active.value || showingImage(active.value)) return
  lineInput.value = String(pos.value.line)
  lineError.value = ''
  lineBar.value = true
  nextTick(() => {
    const field = document.getElementById('jump-line')
    field?.focus()
    field?.select()
  })
}
function dismissLineBar() {
  lineBar.value = false
  pane.value?.focus()
}
function submitLine() {
  const match = /^(\d+)(?:[:：](\d+))?$/.exec(lineInput.value.trim())
  const line = Number(match?.[1]),
    column = Number(match?.[2] ?? 1)
  const doc = active.value?.state?.doc
  if (
    !doc ||
    !match ||
    line < 1 ||
    line > doc.lines ||
    column < 1 ||
    column > doc.line(line).length + 1
  ) {
    lineError.value = '请输入有效的行号和列号。'
    return
  }
  lineBar.value = false
  place(active.value, line - 1, column - 1)
}
function inProject(path, project) {
  return !!path && !!project && within(path, project)
}
function documentFrom(data) {
  if (!data) return
  let tab = tabs.find((t) => t.path && data.path && pathKey(t.path) === pathKey(data.path))
  if (!tab) {
    const id = String(++nextTabId)
    if (!data.path) untitled++
    tab = shallowReactive({
      id,
      path: data.path || '',
      name: data.path ? fileName(data.path) : '未命名 ' + untitled,
      text: data.text ?? '',
      eol: data.eol || 'LF',
      encoding: data.encoding || 'UTF-8',
      detectedIndentation: detectIndentation(data.text ?? ''),
      indentationOverride: null,
      version: data.version,
      firmware: data.firmware,
      pdf: data.pdf,
      image: data.image,
      imageSource: false,
      fileRevision: 0,
      conflict: false,
      failedAutoSave: null,
      missing: false,
      readOnly: !!data.readOnly,
      editors: new Map(),
      baselineText: null,
      state: null,
      baseline: null,
      dirty: false,
      saving: false,
      language: languageOf(data.path),
    })
    tabs.push(tab)
  }
  return tab
}
function addFile(data, preview = false) {
  const tab = documentFrom(data)
  if (tab) activate(tab, focusedGroup.value, preview)
  return tab
}
async function openPath(path, preview = false, gitFolder) {
  if (!(await closeFragments())) return
  const turn = ++navGeneration
  const existing = tabs.find((t) => t.path && pathKey(t.path) === pathKey(path))
  if (existing) {
    activate(existing, focusedGroup.value, preview)
    return existing
  }
  const result = gitFolder && !owningRoot(path, roots.value)
    ? await api.gitFile(gitFolder, path)
    : await api.open(path)
  if (turn === navGeneration) return addFile(result, preview)
}
function addContext(project, name, text) {
  if (!assistantEnabled.value || !trustedRoots.value.includes(project)) throw Error('请先信任对应工程并启用 Chert Agent。')
  if (!text || text.length > 24000) throw Error('请选择 1 至 24000 个字符。')
  assistantReference.value = { project, items: [{ name, text, inline: true }] }
  assistantOpen.value = true
}
function referenceDiagnostic(group, item) {
  const project = owningRoot(group.path, roots.value)
  if (!project) throw Error('请先打开诊断所在的工程。')
  const path = group.path.slice(project.length).replace(/^[\\/]+/, '').replaceAll('\\', '/')
  const location = path + ':' + (item.line + 1) + ':' + (item.column + 1)
  const source = [group.provider, item.code].filter(Boolean).join(' · ')
  addContext(project, '诊断 · ' + group.name + ':' + (item.line + 1), location + ' ' + source + '\n' + item.message)
}
async function referenceGit({ directory, entry, staged }) {
  const repository = gitRepositoryFor(directory)?.root
  const versions = await requestGit(directory, 'diff', {
    path: entry.path, staged, original: staged || entry.worktree === 'R' ? entry.original ?? undefined : undefined,
  })
  const { gitReference } = await import('./assistantAttachments.js')
  const text = await gitReference(versions, entry.path)
  if (!repository || gitRepositoryFor(directory)?.root !== repository) throw Error('仓库已切换，请重新选择差异。')
  addContext(directory, (staged ? '已暂存 · ' : '工作区 · ') + fileName(entry.path), text)
}
async function openAgentReview(review) {
  if (!await closeFragments() || !assistantEnabled.value || !trustedRoots.value.includes(review.root)) return
  const key = JSON.stringify(['agent', review.root, review.agent, review.turn])
  let tab = tabs.find(tab => tab.gitDiff?.key === key)
  const name = fileName(review.path) + '（审阅）'
  const gitDiff = { key, directory: review.root, revision: 'agent', entry: { path: review.path }, review, refresh: 0 }
  if (!tab) {
    tab = shallowReactive({ id: String(++nextTabId), name, path: '', readOnly: true, text: '', dirty: false, editors: new Map(), gitDiff })
    tabs.push(tab)
  } else {
    tab.name = name
    tab.gitDiff = gitDiff
  }
  activate(tab)
}
function reviewChanged(turn, file) {
  assistantPanel.value?.markReviewed(turn, file)
  const tab = editTabFor(file.absolute)
  if (tab && file.state === 'undone') safe(() => syncFile(tab))
}
async function openGitDiff({ directory, entry, staged, revision, shortId, base, preview = false }, background = false) {
  if (!background && !(await closeFragments())) return
  const repositoryRoot = gitRepositoryFor(directory)?.root
  if (!repositoryRoot) return
  const conflict = !revision && !!entry.conflict
  const key = JSON.stringify([directory, repositoryRoot, entry.path, staged, revision, base, conflict])
  let tab = tabs.find((document) => document.gitDiff?.key === key)
  if (!background && !preview && tab && tab.id === activeId.value && !tab.gitDiff.error) {
    return activate(tab)
  }
  const comparison = { key, directory, repositoryRoot, entry, staged, revision, shortId, base, conflict, versions: tab?.gitDiff.versions }
  if (!tab) {
    tab = shallowReactive({
      id: String(++nextTabId),
      path: '',
      name: fileName(entry.path) + (conflict ? '（冲突）' : shortId ? '（' + shortId + '）' : staged ? '（暂存）' : '（工作区）'),
      text: '',
      get readOnly() { return !this.sourceDocument || this.sourceDocument.readOnly },
      get dirty() { return !!this.sourceDocument?.dirty },
      editors: new Map(),
      sourceDocument: undefined,
      gitDiff: comparison,
    })
    tabs.push(tab)
  } else tab.gitDiff = comparison
  if (!background) activate(tab, focusedGroup.value, preview)
  try {
    const versions = await requestGit(directory, conflict ? 'conflict' : 'diff', {
      path: entry.path,
      staged,
      revision, base,
      original: revision || staged || entry.worktree === 'R' ? entry.original ?? undefined : undefined,
    })
    if (!tabs.includes(tab) || tab.gitDiff !== comparison) return
    let sourceDocument = tab.sourceDocument
    let editError
    const path = versions.workingPath
    if (!sourceDocument && path && (conflict || !versions.left.exists || versions.left.text !== null)) {
      try {
        sourceDocument = tabs.find((candidate) => candidate.path && pathKey(candidate.path) === pathKey(path))
        if (!sourceDocument) {
          const data = owningRoot(path, roots.value) ? await api.open(path) : await api.gitFile(directory, path)
          if (tabs.includes(tab) && tab.gitDiff === comparison) sourceDocument = documentFrom(data)
          else if (data?.path && !tabs.some((candidate) => candidate.path && pathKey(candidate.path) === pathKey(data.path))) {
            await api.closeFile(data.path)
          }
        }
      } catch (error) {
        if (tabs.includes(tab) && tab.gitDiff === comparison) {
          editError = '无法编辑当前版本，可继续查看差异。'
          notify(operationFailure(error, '打开工作文件失败'))
        }
      }
    }
    if (!tabs.includes(tab) || tab.gitDiff !== comparison) return
    tab.sourceDocument = sourceDocument
    if (sourceDocument?.dirty) layout.keep(tab.id)
    tab.gitDiff = { ...comparison, versions, editError }
  } catch (error) {
    if (tabs.includes(tab) && tab.gitDiff === comparison) {
      tab.gitDiff = { ...comparison, error: conflict ? '无法加载冲突版本。' : '无法加载文件差异。' }
      notify(gitProblem(error, conflict ? 'conflict' : 'diff'))
    }
  }
}
watch(() => tabs.filter(tab => {
  const comparison = tab.gitDiff
  if (!comparison || applyingRootRemoval.value || tab.sourceDocument?.saving) return false
  if (comparison.review) return !assistantEnabled.value || !trustedRoots.value.includes(comparison.directory)
  const { directory, repositoryRoot } = comparison
  const current = gitRepositoryFor(directory)
  return !trustedRoots.value.includes(directory) || current === null || gitParents.value.has(directory) ||
    (current && current.root !== repositoryRoot)
}), stale => {
  if (!stale.length) return
  const selections = []
  for (const group of editorGroups) {
    for (const tab of stale) {
      if (!group.ids.includes(tab.id)) continue
      if (tab.sourceDocument?.dirty) layout.open(group, tab.sourceDocument, false)
      selections.push([group, tab])
    }
  }
  closeTabs(selections, { confirmDiscard: () => false }).catch(fail)
})

function openWorktree(path) {
  if (!path) return
  if (!roots.value.some((root) => pathKey(root) === pathKey(path))) roots.value = [...roots.value, path]
  recent.value = [path, ...recent.value.filter((item) => item !== path)].slice(0, 8)
  gitProject.value = roots.value.find((root) => pathKey(root) === pathKey(path))
}

function blameRepository(tab) {
  const directory = owningRoot(tab?.path, roots.value)
  const repository = gitRepositoryFor(directory)
  return repository && within(tab.path, repository.root) ? { directory, repository } : null
}

async function blameLine(tab, line) {
  const document = tab.state?.doc
  // The editable position after a final newline is outside Git's line range.
  if (document && (line < 1 || line > document.lines || document.line(line).from === document.length))
    return null
  const location = blameRepository(tab)
  if (!location) throw Error('请先打开 Git 工程中的文件。')
  const info = await requestGit(location.directory, 'blame', {
    path: workspacePathLabel(tab.path, [location.repository.root]), line,
    contents: tab.dirty ? textOf(tab) : undefined,
  })
  return { ...info, directory: location.directory }
}

function showBlameCommit(result) {
  sidebar.value = 'git'
  gitProject.value = result.directory
  gitHistoryTarget.value = { ...result, date: result.authorTime ? new Date(result.authorTime * 1000).toISOString() : undefined }
}

function canEditConflict(tab) {
  const document = documentFor(tab)
  return !!document && !document.readOnly && !document.missing && !document.conflict
}

function conflictIsUnresolved(comparison) {
  return gitRepositoryFor(comparison.directory)?.root === comparison.repositoryRoot &&
    gitEntries(comparison.directory).some((entry) => entry.path === comparison.entry.path && entry.conflict)
}

async function resolveConflict(tab, mode) {
  const comparison = tab?.gitDiff
  if (!comparison?.conflict || !comparison.versions || !conflictIsUnresolved(comparison) ||
    resolvingConflict.value || gitBusy.value) return
  const document = documentFor(tab)
  resolvingConflict.value = true
  try {
    let contents
    if (mode === 'result') {
      if (!canEditConflict(tab) || document.saving) throw Error('请核对并保存当前合并结果。')
      if (document.dirty) await save(false, document)
      if (document.dirty || document.saving) throw Error('合并结果有未保存的修改，请保存后重试。')
      contents = textOf(document)
    }
    await runGit('resolveConflict', {
      path: comparison.entry.path, text: mode, contents, expected: comparison.versions.signature,
    }, false, comparison.directory)
  } finally {
    resolvingConflict.value = false
  }
}

function canStageComparison(comparison) {
  return !gitBusy.value && gitRepositoryFor(comparison.directory)?.root === comparison.repositoryRoot &&
    gitEntries(comparison.directory).some((entry) =>
    entry.path === comparison.entry.path && entry.worktree !== '.' && !entry.conflict)
}

async function runGit(action, options = {}, inline = false, folder = gitDirectory.value) {
  const completed = await executeGit(action, options, inline, folder)
  if (completed && ['stage', 'unstage', 'stageAll', 'stageTracked', 'unstageAll', 'discard',
    'commit', 'commitSelected', 'switch', 'mergeBranch', 'pull', 'stashTracked', 'stashAll', 'applyStash', 'resolveConflict'].includes(action)) {
    const entries = gitEntries(folder)
    await Promise.all(tabs.filter((tab) => tab.gitDiff?.directory === folder && !tab.gitDiff.revision && !tab.gitDiff.conflict).map((tab) => {
      const comparison = tab.gitDiff
      const entry = entries.find((candidate) => candidate.path === comparison.entry.path &&
        (comparison.staged ? candidate.index !== '.' : candidate.worktree !== '.'))
      return openGitDiff({ ...comparison, entry: entry ?? { path: comparison.entry.path } }, true)
    }))
  }
  return completed
}

const projectMenu = ref(null)
const welcomeProjects = computed(() => recent.value.map(path => {
  const name = fileName(path)
  const prefix = path.slice(0, -name.length)
  const parent = prefix.length > 1 && prefix.at(-2) !== ':' ? prefix.slice(0, -1) : prefix
  return { path, name, parent }
}))
const recentProjects = computed(() => recent.value.filter(path =>
  !roots.value.some(folder => pathKey(path) === pathKey(folder))))
function projectAction(action) {
  projectMenu.value?.hidePopover()
  safe(action)
}
async function switchProject(path) {
  if (rootRemovalPending.value || !(await closeFragments())) return
  if (treeMutation.value) throw Error('请等待当前文件操作完成。')
  rootRemovalPending.value = true
  try {
    const selections = editorGroups.flatMap(group => layout.visible(group)
      .filter(tab => tab.gitDiff || owningRoot(tab.path, roots.value)).map(tab => [group, tab]))
    if (selections.some(([, tab]) => documentFor(tab)?.saving)) throw Error('请等待文件保存完成。')
    await closeTabs(selections, {
      confirmDiscard: unsaved => workbenchDialog.value.show({
        title: '切换工程并放弃未保存的修改？',
        detail: unsaved.length + ' 个文件有未保存的修改。',
        cancelLabel: '取消', confirmLabel: '放弃修改并切换',
      }),
      beforeDetach: async () => {
        if (treeMutation.value) throw Error('请等待当前文件操作完成。')
        applyingRootRemoval.value = true
        applyRoot(await api.recent(path))
      },
    })
  } finally {
    rootRemovalPending.value = applyingRootRemoval.value = false
  }
}
async function changeRoot(path) {
  if (!(await closeFragments())) return
  if (treeMutation.value) throw Error('请等待当前文件操作完成。')
  const result = path ? await api.recent(path) : await api.chooseRoot()
  applyRoot(result)
}
function applyRoot(result) {
  if (!result) return
  if (root.value !== result) fileClipboard.value = null
  if (roots.value.includes(result)) refreshIar(result)
  roots.value = [result]
  recent.value = [result, ...recent.value.filter((v) => v !== result)].slice(0, 8)
  sidebar.value = 'files'
  textQuery.value = ''
  fileQuery.value = ''
}
async function addRoot() {
  if (treeMutation.value) throw Error('请等待当前文件操作完成。')
  const path = await api.addRoot()
  if (path && !roots.value.includes(path)) roots.value = [...roots.value, path]
  if (path) sidebar.value = 'files'
}
async function removeRoot(path) {
  if (rootRemovalPending.value) return
  const project = roots.value.find((candidate) => pathKey(candidate) === pathKey(path))
  if (!project) return
  if (treeMutation.value) throw Error('请等待当前文件操作完成。')
  rootRemovalPending.value = true
  try {
    if (!(await closeFragments())) return
    const ownsTab = (tab) => tab.gitDiff
      ? pathKey(tab.gitDiff.directory) === pathKey(project)
      : owningRoot(tab.path, roots.value) === project
    const selections = editorGroups.flatMap((group) =>
      layout.visible(group).filter(ownsTab).map((tab) => [group, tab]),
    )
    if (selections.some(([, tab]) => documentFor(tab)?.saving))
      throw Error('请等待此工程的文件保存完成。')
    const closed = await closeTabs(selections, {
      confirmDiscard: (unsaved) => workbenchDialog.value.show({
        title: '移除工程并放弃未保存的修改？',
        detail: '「' + workspacePathLabel(project, roots.value) + '」中的' +
          (unsaved.length === 1 ? '「' + unsaved[0].name + '」' : unsaved.length + ' 个文件') +
          '有未保存的修改。继续将关闭该工程的标签并放弃这些修改。',
        cancelLabel: '取消',
        confirmLabel: '放弃修改并移除',
      }),
      beforeDetach: async () => {
        if (treeMutation.value) throw Error('请等待当前文件操作完成。')
        applyingRootRemoval.value = true
        roots.value = await api.removeRoot(project)
        fileClipboard.value = null
      },
    })
    if (!closed && applyingRootRemoval.value)
      notify({ tone: 'warning', title: '已保留标签', description: '移除工程期间编辑内容发生变化，相关标签已保留。' })
  } finally {
    rootRemovalPending.value = false
    if (applyingRootRemoval.value) {
      applyingRootRemoval.value = false
      nextTick(() => pane.value?.focus())
    }
  }
}
function closeTab(tab, group = focusedGroup.value, everywhere = false) {
  if (!tab) return
  const groups = everywhere ? editorGroups.filter((member) => member.ids.includes(tab.id)) : [group]
  return closeTabs(groups.map((member) => [member, tab]))
}
function closeGroup(group = focusedGroup.value) {
  if (editorGroups.length < 2) return
  return closeTabs(layout.visible(group).map((tab) => [group, tab]))
}
async function closeTabs(selections, { confirmDiscard, beforeDetach } = {}) {
  const documents = new Map()
  for (const [group, tab] of selections) {
    if (!editorGroups.includes(group) || !group.ids.includes(tab.id)) continue
    if (!documents.has(tab)) documents.set(tab, new Set())
    documents.get(tab).add(group)
  }
  if (!documents.size && !beforeDetach) return false
  const edited = new Set([...documents.keys()].map(documentFor).filter(Boolean))
  const lastView = (source) => !editorGroups.some((group) => group.ids.some((id) => {
    const tab = byId(id)
    return documentFor(tab) === source && !documents.get(tab)?.has(group)
  }))
  const snapshot = (tab) => tab.state?.doc ?? tab.text
  const dirty = new Map()
  for (const source of edited) {
    if (source.dirty && lastView(source)) dirty.set(source, snapshot(source))
  }
  const isClosingReady = () =>
    [...documents].every(([tab, removing]) => [...removing].every((group) =>
      editorGroups.includes(group) && group.ids.includes(tab.id),
    )) && [...edited].every((source) => !source.saving &&
      (!source.dirty || !lastView(source) || dirty.get(source) === snapshot(source)))

  if (!isClosingReady()) return false
  if (dirty.size) {
    const unsaved = [...dirty.keys()]
    const confirmed = confirmDiscard ? await confirmDiscard(unsaved) :
      await api.discard(unsaved.length === 1 ? unsaved[0].name : undefined)
    if (!confirmed || !isClosingReady()) return false
  }
  if (beforeDetach) {
    await beforeDetach()
    if (!isClosingReady()) return false
  }
  if (!documents.size) return true

  ++navGeneration
  pendingJump = null
  lineBar.value = false
  for (const [tab, removing] of documents) {
    for (const group of removing) layout.detach(group, tab.id)
  }
  layout.dropEmptyGroups()
  await Promise.all([...documents.keys()].map(tab => retire(tab)))
  if (!applyingRootRemoval.value) nextTick(() => pane.value?.focus())
  return true
}
async function save(asNew = false, tab = activeDocument.value, convertTo) {
  if (!tab || nonText(tab) || tab.saving || treeMutation.value || (tab.readOnly && !asNew)) return
  if (isTable(tab) && !asNew && !tab.dirty && !convertTo) return
  if (!asNew && (tab.missing || tab.conflict)) {
    throw Error('文件已被其他程序修改或移除。请保留当前编辑并另存为。')
  }
  tab.saving = true
  try {
    if (!asNew && !convertTo && formatOnSave(tab) && canFormatDocument(tab, true) && !resolvingConflict.value) {
      const before = tab.state?.doc ?? tab.text
      try {
        if (!(await formatDocument(tab, true))) return
      } catch (error) {
        if ((tab.state?.doc ?? tab.text) !== before || !tabs.includes(tab) || tab.conflict || tab.missing) return
        notify({ tone: 'warning', title: languages[tab.language].label + ' 保存时格式化失败', description: '将保存当前内容。', detail: errorText(error) })
      }
    }
    const snapshot = tab.state?.doc,
      text = snapshot?.toString() ?? tab.text
    if (!tab.path || asNew) {
      const created = await api.create(text, tab.name, convertTo || tab.encoding, tab.eol)
      if (!created) return
      const { path, version } = created
      treeRevision.value++
      if (asNew && tab.path) {
        addFile({ path, text, version, encoding: convertTo || tab.encoding, eol: tab.eol === 'CRLF' ? 'CRLF' : 'LF' })
        return
      }
      tab.path = path
      tab.version = version
      tab.name = fileName(path)
      tab.language = languageOf(path)
    } else tab.version = await api.save(tab.path, text, tab.version, convertTo || tab.encoding)
    if (convertTo) tab.encoding = convertTo
    tab.failedAutoSave = null
    if (snapshot) tab.baseline = markRaw(snapshot)
    tab.dirty = tab.state && snapshot ? !tab.state.doc.eq(snapshot) : false
  } finally {
    tab.saving = false
  }
}
function related(path, parent) {
  return !!path && (pathKey(path) === pathKey(parent) || within(path, parent))
}
function remapTabs(from, target) {
  for (const tab of tabs) {
    if (!related(tab.path, from)) continue
    const previousName = tab.name
    tab.path = target + tab.path.slice(from.length)
    tab.name = fileName(tab.path)
    if ([previousName, tab.name].some(name => ['image', 'firmware', 'pdf'].includes(fileBadge(name).kind)) &&
        previousName.split('.').at(-1)?.toLowerCase() !== tab.name.split('.').at(-1)?.toLowerCase())
      tab.previewTypeChanged = true
    const language = languageOf(tab.path)
    if (language !== tab.language) {
      tab.highlighted = false
      tab.language = language
    }
  }
}
async function syncFile(tab, reopen) {
  if (!tab.path || tab.saving || treeMutation.value || checking.has(tab)) return
  const path = tab.path
  const version = tab.version
  checking.add(tab)
  try {
    const data = reopen
      ? await api.redecode(path, version, reopen === 'auto' ? undefined : reopen)
      : await api.refreshFile(path, tab.previewTypeChanged ? '' : version)
    if (
      !tabs.includes(tab) ||
      tab.path !== path ||
      tab.version !== version ||
      tab.saving ||
      treeMutation.value
    )
      return
    if (data?.missing) {
      if (!tab.missing) notify({
        tone: 'warning', title: '磁盘文件已移除或移动',
        description: tab.name + (nonText(tab) ? ' 已从磁盘移除。' : ' 的当前内容可另存为。'),
      })
      tab.missing = true
      return
    }
    tab.missing = false
    if (!data) return
    if (tab.dirty) {
      if (!tab.conflict) notify({
        tone: 'warning', title: '文件在外部发生变化',
        description: tab.name + ' 已被其他程序修改。当前编辑已保留，可另存为新文件。',
      })
      tab.conflict = true
      return
    }
    tab.conflict = false
    tab.version = data.version
    tab.encoding = data.encoding || 'UTF-8'
    tab.eol = data.eol
    tab.readOnly = !!data.readOnly
    if (tab.image !== data.image) tab.imageSource = false
    tab.image = data.image
    tab.firmware = data.firmware
    tab.pdf = data.pdf
    tab.previewTypeChanged = false
    tab.text = data.text ?? ''
    tab.detectedIndentation = detectIndentation(tab.text)
    tab.pendingHistory = null
    tab.baselineText = null
    tab.state = null
    tab.fileRevision++
  } catch (error) {
    if (reopen) throw error
    if (!tab.conflict && tab.path === path) fail(error)
    if (tab.path === path) tab.conflict = true
  } finally {
    checking.delete(tab)
  }
}
function filesChanged(change) {
  if (change.refreshFileIndex) {
    searchPanel.value?.filesChanged()
    return
  }
  for (const project of roots.value) {
    if (!change.paths?.some(path => inProject(path, project) && /\.(ewp|eww|xcl)$/i.test(path))) continue
    clearTimeout(iarRefreshTimers.get(project))
    iarRefreshTimers.set(project, setTimeout(() => {
      iarRefreshTimers.delete(project)
      refreshIar(project)
    }, 500))
  }
  if (change.error) {
    fail(change.error)
    return
  }
  scheduleGit([...(change.paths ?? []), ...(change.gitPaths ?? [])])
  if (change.git) return
  invalidatePreviews(change.paths)
  if (change.structure) {
    treeRevision.value++
    searchPanel.value?.filesChanged(change.pendingChanges)
  }
  for (const tab of tabs) {
    const review = tab.gitDiff?.review
    if (review && (!change.paths.length || change.paths.some(path => related(review.root + '/' + review.path, path))))
      tab.gitDiff = { ...tab.gitDiff, refresh: tab.gitDiff.refresh + 1 }
    if (tab.path && (!change.paths.length || change.paths.some((path) => related(tab.path, path))))
      syncFile(tab)
  }
}
function syncOpenFiles() {
  scheduleGit()
  for (const tab of tabs) syncFile(tab)
}
async function fileOperation(operation, ...args) {
  if (operation === 'treeReveal' || operation === 'treeCopyPath') return api[operation](...args)
  if (treeMutation.value || tabs.some((tab) => tab.saving))
    throw Error('文件操作正在进行，请稍后重试。')
  treeMutation.value = true
  try {
    if (operation === 'treeTrash') {
      const paths = args[0]
      if (tabs.some((tab) => tab.dirty && paths.some((path) => related(tab.path, path))))
        throw Error('选中项包含未保存的文件，请先保存或关闭相关标签。')
      const result = await api.treeTrash(paths)
      for (const tab of [...tabs]) {
        if (!result.removed.some((path) => related(tab.path, path))) continue
        if (tab.dirty) tab.missing = true
        else await closeTab(tab, focusedGroup.value, true)
      }
      if (result.failures.length) notify({
        title: '部分文件处理失败', detail: result.failures.map(errorText).join('\n'),
      })
      return result
    }
    if (operation === 'treeTransfer') {
      const [paths, target, copy] = args
      const completed = []
      const failures = []
      for (const path of paths) {
        try {
          const result = await api.treeTransfer(path, target, copy)
          if (!copy) remapTabs(result.from, result.path)
          completed.push(result)
        } catch (error) {
          failures.push(
            fileName(path) + '：' + errorText(error),
          )
        }
      }
      if (failures.length) notify({
        title: '部分文件处理失败', description: '已处理 ' + completed.length + ' 个项目。',
        detail: failures.join('\n'),
      })
      return completed
    }
    const result = await api[operation](...args)
    if (operation === 'treeRename') remapTabs(result.from, result.path)
    if (operation === 'treeCreate' && !args[2]) await openPath(result)
    return result
  } finally {
    treeMutation.value = false
    treeRevision.value++
    syncOpenFiles()
  }
}
function documentProvider(tab) {
  if (tab && !tab.missing) return availableProvider(tab.path, tab.language)
}
function canNavigate(tab, method = 'definition') {
  return !!documentProvider(tab) && !!serviceFor(tab.language, method) && !!owningRoot(tab.path, roots.value)
}
function canUseLanguageService(tab) {
  return !!documentProvider(tab) && !tab.readOnly
}
async function requestLanguageFeature(method, tab, position, options, headerCompletion) {
  const assistance = ['completion', 'signatureHelp', 'codeActions', 'formatDocument'].includes(method)
  const available = assistance ? canUseLanguageService(tab) : canNavigate(tab, method)
  if (!position || !available || !serviceFor(tab.language, method)) return null
  const { line, column } = position
  const path = tab.path
  const document = tab.state?.doc
  if (usesWorker(tab.language) && (document ?? tab.text).length > analysisLimit(tab.language)) {
    if (method === 'formatDocument') throw Error(limitMessage(tab.language))
    return null
  }
  const revision = tab.fileRevision
  const project = owningRoot(path, roots.value)
  const provider = documentProvider(tab)
  const vue = tab.language === 'vue' && serviceEnabled('vueTypes')
  const sourceTabs = vue ? tabs.filter(candidate => candidate === tab || (
    candidate.dirty && candidate.path && !candidate.missing && ['vue', 'web'].includes(languageGroup(candidate.language))
    && project && owningRoot(candidate.path, roots.value) === project
  )) : usesWorker(tab.language) ? [tab] : tabs.filter((candidate) =>
    documentProvider(candidate) === provider && (project ? owningRoot(candidate.path, roots.value) === project : candidate === tab),
  )
  const openDocuments = sourceTabs.map((source) => ({
    source, path: source.path, dirty: source.dirty, doc: source.state?.doc ?? source.text,
  }))
  const documents = Object.fromEntries(
    openDocuments.filter(({ dirty }) => dirty || usesWorker(tab.language)).map(({ path, doc }) => [path, doc.toString()]),
  )
  const compilation = compilationOptions(path)
  const result = await api[method === 'formatDocument' ? 'formatLanguageDocument' : method](
    path,
    line - 1,
    column - 1,
    documents,
    sourceTabs.map((source) => source.path),
    compilation,
    options,
    headerCompletion,
  )
  const current = compilationOptions(path)
  if (!tabs.includes(tab) || documentProvider(tab) !== provider || tab.path !== path || tab.state?.doc !== document ||
      tab.fileRevision !== revision || owningRoot(path, roots.value) !== project ||
      current.database !== compilation.database || current.generation !== compilation.generation ||
      openDocuments.some(({ source, path, dirty, doc }) =>
        !tabs.includes(source) || source.path !== path || source.dirty !== dirty || (source.state?.doc ?? source.text) !== doc,
      ))
    return
  return result
}
function canChangeDocument(tab, saving = false) {
  return !!tab?.path && !tab.missing &&
    !tab.readOnly && !tab.conflict && (!tab.saving || saving) &&
    !treeMutation.value && !rootRemovalPending.value
}

function canFormatDocument(tab, saving = false) {
  if (!canChangeDocument(tab, saving) || !servicesAllowed(tab.path)) return false
  const formatter = serviceFor(tab.language, 'formatDocument')
  return !!formatter && serviceEnabled(formatter === 'ruff' ? 'pythonFormat' : languageGroup(tab.language))
}

function canApplyLanguageEdit(tab, method) {
  return canChangeDocument(tab) && canUseLanguageService(tab) && !!serviceFor(tab.language, method)
}

function canRename(tab) {
  return canApplyLanguageEdit(tab, 'renameSymbol') && canNavigate(tab, 'prepareRename')
}

const editTabFor = (path) => tabs.find(tab => tab.path && pathKey(tab.path) === pathKey(path))
const editDocFor = (tab, data) => tab?.state?.doc ?? Text.of((tab?.text ?? data.text).split('\n'))

function languageEditContext(tab, method) {
  const { path, version, fileRevision } = tab
  const doc = tab.state?.doc ?? tab.text
  const project = owningRoot(path, roots.value)
  const compilation = compilationOptions(path)
  return () => {
    const current = compilationOptions(path)
    if (!tabs.includes(tab) || !canApplyLanguageEdit(tab, method) || tab.path !== path || tab.version !== version ||
        tab.fileRevision !== fileRevision || (tab.state?.doc ?? tab.text) !== doc ||
        owningRoot(path, roots.value) !== project ||
        current.database !== compilation.database || current.generation !== compilation.generation)
      throw Error('源文件或工程配置已变化，请重新执行操作。')
  }
}

function assertEditFile(data, tab) {
  if (data.readOnly || typeof data.text !== 'string' || tab?.readOnly)
    throw Error(fileName(data.path) + ' 为只读文件。')
  if (tab && (tab.version !== data.version || tab.missing || tab.conflict || tab.saving))
    throw Error(fileName(data.path) + ' 已变化或正在保存，请重新预览。')
}

async function previewCppEdits(source, edits, symbol) {
  if (!edits?.length) throw Error('语言服务未返回可应用的修改。')
  const paths = edits.map(({ path }) => path)
  const files = await api.editSnapshots(source.path, paths)
  if (new Set(files.map(({ path }) => pathKey(path))).size !== files.length)
    throw Error('语言服务返回了重复的文件编辑。')
  return files.map((data, index) => {
    const tab = editTabFor(data.path)
    assertEditFile(data, tab)
    const doc = editDocFor(tab, data)
    const changes = checkedTextEdits(doc, edits[index].edits).map(change => {
      const before = doc.sliceString(change.from, change.to)
      if (symbol && before !== symbol)
        throw Error(fileName(data.path) + ' 中的符号位置已变化，请重新预览。')
      const line = doc.lineAt(change.from)
      return { ...change, before, line: line.number, context: line.text,
        leading: doc.sliceString(Math.max(line.from, change.from - 60), change.from),
        trailing: doc.sliceString(change.to, Math.max(change.to, Math.min(line.to, change.to + 90))),
      }
    })
    return { path: data.path, label: workspacePathLabel(data.path, roots.value), version: data.version,
      tab, doc, changes }
  }).filter(({ changes }) => changes.length)
}

async function applyCppEdits(source, group, files, guard) {
  const { editDocument } = await import('./projectReplace.js')
  const paths = files.map(({ path }) => path)
  const validate = (snapshots) => {
    guard()
    for (const [index, file] of files.entries()) {
      const data = snapshots[index]
      const tab = editTabFor(file.path)
      assertEditFile(data, tab)
      if (data.version !== file.version || tab !== file.tab ||
          !editDocFor(tab, data).eq(file.doc))
        throw Error(fileName(file.path) + ' 在预览后已变化，请重新执行操作。')
    }
  }
  validate(await api.editSnapshots(source.path, paths))
  const opened = []
  try {
    for (const file of files) {
      if (!file.tab) opened.push(await api.open(file.path))
    }
    validate(await api.editSnapshots(source.path, paths))
    for (const data of opened) {
      const file = files.find(({ path }) => pathKey(path) === pathKey(data.path))
      if (!file || data.version !== file.version || data.readOnly)
        throw Error(fileName(data.path) + ' 的编辑基线已变化，请重新执行操作。')
    }
  } catch (error) {
    await Promise.all(opened.filter(({ path }) => !editTabFor(path)).map(({ path }) => api.closeFile(path)))
    throw error
  }
  const edited = files.map(file => ({ ...file,
    tab: file.tab ?? documentFrom(opened.find(({ path }) => pathKey(path) === pathKey(file.path))),
  }))
  for (const { tab, changes } of edited) {
    if (!editorGroups.some(group => group.ids.includes(tab.id))) group.ids.push(tab.id)
    editDocument(tab, changes, undefined, 'input.languageEdit')
    editorChanged(tab)
  }
}

async function renameCpp(position = pos.value) {
  const source = active.value
  if (!canRename(source) || !source.state) return
  const turn = ++cppEditRequest
  const group = focusedGroup.value
  const guard = languageEditContext(source, 'renameSymbol')
  const prepared = await requestLanguageFeature('prepareRename', source, position)
  if (turn !== cppEditRequest || active.value !== source || prepared === undefined) return
  if (!prepared) {
    notify({ tone: 'info', title: '请将光标放到要重命名的符号上' })
    return
  }
  guard()
  const range = prepared.range ?? prepared
  const doc = source.state.doc
  const from = offsetAt(doc, range.start)
  const to = offsetAt(doc, range.end)
  if (from === undefined || to === undefined || from >= to) throw Error('无法定位需要重命名的符号。')
  const originalName = doc.sliceString(from, to)
  cppRename.value = {
    name: originalName,
    async preview(name) {
      guard()
      const cpp = documentProvider(source) === 'clangd'
      const iar = cpp && iarProjects.value.get(owningRoot(source.path, roots.value))
      if (iar?.database && !iar.error && iar.index?.status !== 'complete')
        throw Error('C/C++ 工程仍在建立索引，请在索引完成后预览。')
      const web = languageGroup(source.language) === 'web'
      const identifier = web ? /^[$_\p{ID_Start}][$\u200C\u200D_\p{ID_Continue}]*$/u : /^[_\p{ID_Start}][_\p{ID_Continue}]*$/u
      if (!identifier.test(name)) throw Error(cpp ? '请输入有效的 C/C++ 标识符。' : '请输入有效的标识符。')
      const edits = await requestLanguageFeature('renameSymbol', source, position, name)
      guard()
      const files = await previewCppEdits(source, edits, originalName)
      guard()
      const count = files.reduce((total, file) => total + file.changes.length, 0)
      if (!count) throw Error('未找到需要重命名的位置。')
      return { name, files, count }
    },
    apply: ({ files }) => applyCppEdits(source, group, files, guard),
  }
}

function currentDiagnostic(path, item) {
  const tab = editTabFor(path)
  const packet = diagnostics.value.get(pathKey(path))
  return canApplyLanguageEdit(tab, 'codeActions') && tab.state && packet?.doc === tab.state.doc && packet.items.includes(item) ? tab : null
}

async function requestDiagnosticFixes(path, item) {
  const source = currentDiagnostic(path, item)
  if (!source) throw Error('诊断已更新，请重新选择。')
  const group = focusedGroup.value
  const guard = () => {
    sourceGuard()
    if (!currentDiagnostic(path, item)) throw Error('诊断已更新，请重新选择。')
  }
  const sourceGuard = languageEditContext(source, 'codeActions')
  const { line, column, endLine, endColumn, message, code } = item
  const actions = await requestLanguageFeature('codeActions', source, { line: line + 1, column: column + 1 }, {
    endLine, endColumn, message, code,
  })
  guard()
  return (actions ?? []).map(({ title, files }) => ({
    title,
    async run() {
      guard()
      const preview = await previewCppEdits(source, files)
      await applyCppEdits(source, group, preview, guard)
    },
  }))
}

async function quickFixCpp() {
  const source = active.value
  if (!canApplyLanguageEdit(source, 'codeActions') || !source.state) return
  const packet = diagnostics.value.get(pathKey(source.path))
  const { line, column } = pos.value
  if (line < 1 || line > source.state.doc.lines) return
  const items = packet?.doc === source.state.doc ? packet.items : []
  const item = items.find(item => item.line === line - 1 && item.column <= column - 1 &&
      (item.endLine > line - 1 || item.endColumn >= column - 1)) ??
    items.find(item => item.line === line - 1) ??
    (column > source.state.doc.line(line).length ? items.find(item => item.line === line) : null)
  if (!item) {
    notify({ tone: 'info', title: '请将光标放到需要修复的诊断上' })
    return
  }
  if (!problemsOpen.value) toggleProblems()
  await nextTick()
  problemsPanel.value?.openFix(source.path, item)
}

function indentationFor(tab) {
  const override = tab.path ? indentOverrides.value.get(pathKey(tab.path)) : tab.indentationOverride
  return override ?? (tab.language === 'make' ? makeIndentation : tab.detectedIndentation) ?? null
}

function setIndentation(tab, setting) {
  if (!tabs.includes(tab)) return
  if (!setting) tab.detectedIndentation = detectIndentation(textOf(tab))
  if (tab.path) {
    const key = pathKey(tab.path)
    const next = new Map(indentOverrides.value)
    next.delete(key)
    if (setting) next.set(key, setting)
    if (next.size > 256) next.delete(next.keys().next().value)
    indentOverrides.value = next
    localStorage.setItem('chert.fileIndentation', JSON.stringify([...next]))
  } else tab.indentationOverride = setting
  if (tab === activeDocument.value) nextTick(() => pane.value?.focus())
}

function openIndentation() {
  if (!activeDocument.value || previewOnly(activeDocument.value)) return
  indentTarget.value = activeDocument.value
  pickerMode.value = 'indentation'
  return picker.value?.open()
}

async function formatDocument(tab = active.value, saving = false) {
  if (!canFormatDocument(tab, saving)) return false
  const { editDocument } = await import('./projectReplace.js')
  if (!canFormatDocument(tab, saving)) return false
  const { path, fileRevision } = tab
  const snapshot = tab.state?.doc ?? tab.text
  const indentation = indentationFor(tab)
  let changes
  if (serviceFor(tab.language, 'formatDocument') === 'lsp') {
    const { width, tabs } = indentation ?? defaultIndentation
    const edits = await requestLanguageFeature('formatDocument', tab, { line: 1, column: 1 }, {
      tabSize: width, insertSpaces: !tabs,
    })
    if (edits === undefined) return false
    changes = checkedTextEdits(editDocFor(tab, { text: snapshot.toString() }), edits ?? [])
  } else {
    changes = await api.formatDocument(path, snapshot.toString(), indentation)
  }
  if (!tabs.includes(tab) || !canFormatDocument(tab, saving) || tab.path !== path ||
      tab.fileRevision !== fileRevision || (tab.state?.doc ?? tab.text) !== snapshot ||
      indentationFor(tab) !== indentation) return false
  if (changes.length) {
    editDocument(tab, changes, undefined, 'input.format')
    if (!tab.detectedIndentation) tab.detectedIndentation = detectIndentation(textOf(tab))
    editorChanged(tab)
  }
  return true
}

async function findDefinition(tab, position) {
  const result = await requestLanguageFeature('definition', tab, position)
  return result && { ...result, label: workspacePathLabel(result.path, roots.value) }
}
const hoverCppSymbol = (tab, position) => requestLanguageFeature('hover', tab, position)
const completeCpp = (tab, position, trigger, header) => requestLanguageFeature('completion', tab, position, trigger, header)
function hintCpp(tab, doc, start, end) {
  if (!documentProvider(tab) || !serviceFor(tab.language, 'inlayHints')) return null
  const lastColumn = end === doc.lines ? doc.line(end).length : undefined
  return api.inlayHints(tab.path, { start, end, lastColumn, revision: diagnosticRevision(doc) }, compilationOptions(tab.path))
}
const signatureCpp = (tab, position) => requestLanguageFeature('signatureHelp', tab, position)
async function implementation(position = pos.value, group = focusedGroup.value, tab = active.value) {
  if (!canNavigate(tab, 'implementation')) return
  const origin = codePosition(group)
  const turn = ++definitionRequest
  const locations = await requestLanguageFeature('implementation', tab, position)
  if (!locations || turn !== definitionRequest || focusedGroup.value !== group ||
      byId(group.activeId) !== tab || !sameCodePosition(origin, codePosition(group))) return
  if (locations.length === 1) return jumpSymbolLocation(group, locations[0], origin)
  if (locations.length) return navigation.get(group.id)?.showDefinitions(locations, origin, 'implementations')
  const index = iarProjects.value.get(owningRoot(tab.path, roots.value))?.index
  notify({ tone: 'info', title: '当前工程中没有找到实现', description:
    index && index.status !== 'complete' ? '工程仍在后台索引。' : undefined })
}
function showReferences(position = pos.value, group = focusedGroup.value, tab = active.value) {
  if (!canNavigate(tab, 'references')) return
  return navigation.get(group.id)?.showReferences(() => requestLanguageFeature('references', tab, position), codePosition(group))
}
function codePosition(group) {
  const tab = byId(group.activeId)
  if (!tab?.path || tab.missing || tab.gitDiff || previewOnly(tab)) return null
  const position = editors.get(group.id)?.navigationPosition(tab)
  return position && { ...position, group: group.id, path: tab.path }
}
function sameCodePosition(left, right) {
  return left && right && left.group === right.group && pathKey(left.path) === pathKey(right.path) &&
    left.line === right.line && left.column === right.column
}
function pushCodePosition(history, position) {
  if (!position) return
  const entries = history.value
  const previous = sameCodePosition(position, entries.at(-1)) ? entries.slice(0, -1) : entries
  history.value = [...previous.slice(-79), position]
}
async function jumpSymbolLocation(group, location, origin = codePosition(group)) {
  focusGroup(group)
  const target = await openPath(location.path)
  if (!target) return
  const destination = { path: target.path, group: group.id, line: location.line, column: location.column }
  if (origin && !sameCodePosition(origin, destination)) {
    pushCodePosition(codeBack, origin)
    codeForward.value = []
  }
  place(target, location.line, location.column)
}
async function navigateCodeHistory(direction) {
  if (applyingRootRemoval.value) return
  if (direction < 0 && navigation.get(focusedId.value)?.dismissLocations()) {
    pane.value?.focus()
    return
  }
  if (document.querySelector('dialog[open]')) return
  const history = direction < 0 ? codeBack : codeForward
  const opposite = direction < 0 ? codeForward : codeBack
  const origin = codePosition(focusedGroup.value)
  while (history.value.length) {
    const entry = history.value.at(-1)
    const permitted = owningRoot(entry.path, roots.value) || tabs.some((tab) =>
      tab.path && !tab.missing && pathKey(tab.path) === pathKey(entry.path),
    )
    const atEntry = sameCodePosition(origin, entry) && origin.viewport.top === entry.viewport.top &&
      origin.viewport.left === entry.viewport.left
    if (!permitted || atEntry) {
      history.value = history.value.slice(0, -1)
      continue
    }
    const group = editorGroups.find((candidate) => candidate.id === entry.group) || focusedGroup.value
    focusGroup(group)
    let target
    try {
      target = await openPath(entry.path)
    } catch (error) {
      history.value = history.value.filter((position) => position !== entry)
      throw error
    }
    if (!target) return
    history.value = history.value.filter((position) => position !== entry)
    pushCodePosition(opposite, origin)
    place(target, entry.line, entry.column, undefined, entry.viewport)
    await nextTick()
    await new Promise(resolve => requestAnimationFrame(resolve))
    return
  }
}
function queueCodeHistory(direction, source) {
  if (source) {
    const now = performance.now()
    // Some mouse drivers report the same gesture to both Electron and the renderer.
    if (lastHistoryInput?.direction === direction && lastHistoryInput.source !== source &&
      now - lastHistoryInput.time < 150) return
    lastHistoryInput = { direction, source, time: now }
  }
  menu.value = ''
  codeHistoryTask = codeHistoryTask.then(() => navigateCodeHistory(direction)).catch(fail)
}
function codeHistoryMouse(event) {
  if (event.button !== 3 && event.button !== 4) return
  event.preventDefault()
  event.stopPropagation()
  if (event.type === 'mouseup') queueCodeHistory(event.button === 3 ? -1 : 1, 'mouse')
}
async function definition(position = pos.value, prefetched, group = focusedGroup.value, tab = active.value) {
  if (!tab || !root.value || !position) return
  if (!canNavigate(tab)) {
    const waiting = cppEnabled.value && serviceFor(tab.language) === 'clangd' && waitingForIar(owningRoot(tab.path, roots.value))
    notify({ tone: 'info', title: '定义跳转', description: waiting ? compileStatus.value?.label : '请打开支持定义跳转的工程文件。' })
    return
  }
  focusGroup(group)
  const request = ++definitionRequest
  const generation = navGeneration
  const current = () => request === definitionRequest && generation === navGeneration && active.value === tab
  let result
  try {
    result = await prefetched
  } catch {
    // A hover query can fail while clangd starts; a deliberate jump can retry it.
  }
  if (!current()) return
  try {
    result ??= await findDefinition(tab, position)
  } catch (error) {
    if (current()) throw error
    return
  }
  if (result === undefined || !current()) return
  if (!result) {
    const project = owningRoot(tab.path, roots.value)
    const index = iarProjects.value.get(project)?.index
    notify(index && index.status !== 'complete'
      ? { tone: 'info', title: '此位置暂时没有可跳转的定义', description: '工程仍在后台索引。' }
      : { tone: 'info', title: '此位置没有可跳转的定义' })
    return
  }
  if (!owningRoot(result.path, roots.value) && !tabs.some(item => item.path && pathKey(item.path) === pathKey(result.path))) {
    notify({
      tone: 'info', title: '定义位于当前工作区外',
      description: '可通过「打开文件」查看 ' + fileName(result.path) + '。', detail: result.path,
    })
    return
  }
  const navigator = navigation.get(group.id)
  if (result.locations?.length > 1 && navigator)
    return navigator.showDefinitions(result.locations, codePosition(group))
  return jumpSymbolLocation(group, result)
}
async function prepareReplacement(request) {
  const { prepareReplacement } = await import('./projectReplace.js')
  return prepareReplacement(request, tabs, roots.value)
}
async function applyReplacement(preview, selections) {
  if (treeMutation.value) throw Error('文件操作正在进行，请稍后重试。')
  const { applyReplacement } = await import('./projectReplace.js')
  const result = await applyReplacement(preview, selections, tabs, roots.value, layout.keep)
  scheduleSession()
  return result
}
function openSearch(mode, replace = false) {
  searchMode.value = mode
  sidebar.value = 'search'
  nextTick(() => (replace ? searchPanel.value?.openReplace() : searchPanel.value?.focus()))
}
async function closeFragments(force = false) {
  if (!fragmentRequest.current) return true
  if (!force && fragmentView.value && !(await fragmentView.value.canClose())) return false
  fragmentRequest.current = null
  nextTick(() => pane.value?.focus())
  return true
}
async function openFragments(request) {
  if (!(await closeFragments())) return
  fragmentRequest.current = markRaw(request)
}
async function jumpFragment(hit) {
  await closeFragments(true)
  if (hit.large) searchPanel.value?.activate(hit)
  else await jumpMatch(hit)
}
function setTableSource(group, source) {
  const id = group.activeId
  lineBar.value = false
  group.views[id] = { ...group.views[id], tableSource: source }
  scheduleSession()
}
function markdownMode(group) {
  return byId(group.activeId)?.language === 'markdown'
    ? group.views[group.activeId]?.markdownMode || 'preview'
    : 'source'
}
function setMarkdownMode(group, mode) {
  const id = group.activeId
  group.views[id] = { ...group.views[id], markdownMode: mode }
  scheduleSession()
}
async function searchCurrentFile(replace = false) {
  if (active.value?.pdf) return pdfViews.get(focusedId.value)?.find()
  if (showingTable(focusedGroup.value)) {
    if (!replace) return tableViews.get(focusedId.value)?.find()
    setTableSource(focusedGroup.value, true)
    pendingJump = { id: activeId.value, replace: true }
    return nextTick(flushJump)
  }
  if (active.value?.firmware) return firmwareViews.get(focusedId.value)?.find()
  if (showingImage(active.value)) return
  const group = focusedGroup.value
  if (markdownMode(group) === 'preview') {
    setMarkdownMode(group, 'split')
    await nextTick()
  }
  if (focusedId.value !== group.id) return
  if (replace) pane.value?.replace()
  else pane.value?.find()
}
function jumpOutline(group, line, column) {
  focusGroup(group)
  if (markdownMode(group) !== 'source') group.markdownLocation = { line }
  if (markdownMode(group) !== 'preview') place(byId(group.activeId), line, column)
}
async function followMarkdown(group, path, fragment) {
  const source = byId(group.activeId)
  const mode = markdownMode(group)
  const result = await api.markdownLink(source.path, path)
  if (!result || !editorGroups.includes(group) || group.activeId !== source.id) return
  focusGroup(group)
  const tab = addFile(result)
  if (tab?.language === 'markdown') {
    setMarkdownMode(group, mode)
    group.markdownLocation = fragment ? { anchor: fragment } : null
  }
}
async function jumpMatch(hit, preview = false) {
  const tab = await openPath(hit.path, preview)
  if (tab) place(tab, hit.line, hit.column, hit)
}
function switchPane(value) {
  sidebar.value = sidebar.value === value ? '' : value
  if (sidebar.value === 'search') openSearch('content')
  if (sidebar.value === 'git' && !gitResult.value) void refreshGit([gitDirectory.value])
}
function openSettings(trigger, section) {
  safe(async () => {
    if (!settingsDialog.value) {
      settingsDialog.value = (await import('./SettingsDialog.vue')).default
      await nextTick()
    }
    settings.value?.showModal(trigger, section)
  })
}
function showSettings(event) {
  openSettings(event?.currentTarget || document.activeElement)
}
async function newFile() {
  if (await closeFragments()) addFile({ text: '' })
}
async function openFile(encoding) {
  if (!(await closeFragments())) return
  const selected = await api.chooseFile(typeof encoding === 'string' ? encoding : undefined)
  if (selected?.root) applyRoot(selected.root)
  else addFile(selected)
}
async function openPicker(mode = 'commands') {
  pickerMode.value = mode
  await nextTick()
  return picker.value.open()
}
const symbolProject = computed(() => owningRoot(active.value?.path, roots.value) ?? root.value)
const symbolLanguage = computed(() => {
  const language = active.value?.language
  return language && serviceFor(language, 'workspaceSymbols') ? language : 'cpp'
})
const symbolSearchRevision = computed(() => {
  const project = symbolProject.value
  const options = compilationOptions(project, serviceFor(symbolLanguage.value))
  return JSON.stringify([project, symbolLanguage.value, options, waitingForIar(project), iarProjects.value.get(project)?.index?.status])
})
const symbolKinds = { 2: '模块', 3: '命名空间', 5: '类', 6: '方法', 7: '属性', 8: '字段',
  9: '构造函数', 10: '枚举', 11: '接口', 12: '函数', 13: '变量', 14: '常量', 22: '枚举成员',
  23: '结构体', 25: '运算符', 26: '类型参数' }
async function searchSymbols(query) {
  const language = symbolLanguage.value
  if (!serviceEnabled(languageGroup(language))) throw Error('语言服务已停用。')
  const project = symbolProject.value
  if (!project) return { entries: [] }
  if (!trustedRoots.value.includes(project)) throw Error('信任此工程后可搜索符号。')
  const provider = serviceFor(language)
  const options = compilationOptions(project, provider)
  if (provider === 'clangd' && waitingForIar(project)) {
    const iar = iarProjects.value.get(project)
    if (iar?.error) throw Error(iar.error)
    if (iar?.targets.length && !iar.selected) throw Error('请先选择 IAR 构建配置。')
    return { entries: [], indexing: true }
  }
  const group = focusedGroup.value
  const origin = codePosition(group)
  const { rows, indexing } = await api.workspaceSymbols(project, query, options, language)
  const entries = rows.map(row => ({
    id: JSON.stringify([row.path, row.line, row.column, row.name]),
    label: [row.scope, row.name].filter(Boolean).join('::'),
    detail: workspacePathLabel(row.path, roots.value) + ' · ' + (row.line + 1),
    category: symbolKinds[row.kind] ?? '符号',
    run: () => roots.value.includes(project) && jumpSymbolLocation(group, row, origin),
  }))
  return { entries, indexing }
}
const openSymbols = () => openPicker('symbols')
const openCommands = () => openPicker('commands')
const openSnippets = () => openPicker('snippets')
const openOutline = () => {
  if (active.value?.pdf) return pdfViews.get(focusedId.value)?.toggleOutline()
  if (!previewOnly(active.value)) navigation.get(focusedId.value)?.showOutline()
}
function editorMenuRows(edits) {
  return editorCommands
    .filter((command) => Boolean(command.edits) === edits)
    .map((command) => [
      command.label,
      command.shortcut,
      () => pane.value?.runCommand(command.id),
      !active.value ||
        (command.edits && active.value.readOnly) ||
        !pane.value?.canRunCommand(command.id),
    ])
}
const menuItems = computed(() => ({
  文件: [
    ['新建文件', 'Ctrl+N', newFile],
    ['新建窗口', 'Ctrl+Shift+N', () => api.newWindow()],
    ['打开文件…', 'Ctrl+O', openFile],
    ['选择编码打开…', '', () => openPicker('openEncoded')],
    ['打开工程…', 'Ctrl+Shift+O', () => changeRoot()],
    ['将文件夹添加到工作区…', '', addRoot],
    ['工程信任…', '', () => manageTrust(currentProject.value), !root.value],
    ['保存', 'Ctrl+S', () => save(), !activeDocument.value || activeDocument.value.readOnly],
    ['另存为新文件…', 'Ctrl+Shift+S', () => save(true), !activeDocument.value || nonText(activeDocument.value)],
    ['关闭标签', 'Ctrl+W', () => closeTab(active.value), !active.value],
  ],
  编辑: [
    ['撤销', 'Ctrl+Z', () => pane.value?.undo(), !active.value],
    ['重做', 'Ctrl+Shift+Z', () => pane.value?.redo(), !active.value],
    ['在工程中搜索…', 'Ctrl+Shift+F', () => openSearch('content')],
    ['在工程中替换…', 'Ctrl+Shift+H', () => openSearch('content', true)],
    ['文件内查找', 'Ctrl+F', () => searchCurrentFile(), !active.value || showingImage(active.value)],
    ['文件内替换', 'Ctrl+H', () => searchCurrentFile(true), !active.value || active.value.readOnly || showingImage(active.value)],
    ['重命名符号…', 'F2', renameCpp, !canRename(active.value)],
    ['格式化文档', 'Ctrl+Alt+L', () => formatDocument(), !canFormatDocument(active.value)],
    ['设置文件缩进…', '', openIndentation, !activeDocument.value || previewOnly(activeDocument.value)],
    ...editorMenuRows(true),
    [
      '插入代码片段…',
      '',
      openSnippets,
      !active.value || active.value.readOnly || !pane.value?.listSnippets().length,
    ],
  ],
  选择: editorMenuRows(false),
  视图: [
    ['命令面板…', 'Ctrl+Shift+P', openCommands],
    ['向右拆分编辑器', 'Ctrl+\\', splitEditor, !active.value],
    ['关闭编辑器组', '', () => closeGroup(), editorGroups.length === 1],
    [
      focusedGroup.value.pinned.includes(activeId.value) ? '取消固定标签' : '固定标签',
      '',
      () => pinTab(focusedGroup.value, active.value),
      !active.value,
    ],
    ['切换标签…', 'Ctrl+Tab', () => openSwitcher(), !tabs.length],
    [
      'Markdown 并排预览',
      '',
      () => setMarkdownMode(focusedGroup.value, 'split'),
      active.value?.language !== 'markdown' || !!fragmentRequest.current,
    ],
    [
      'Markdown 预览',
      '',
      () => setMarkdownMode(focusedGroup.value, 'preview'),
      active.value?.language !== 'markdown' || !!fragmentRequest.current,
    ],
    [
      'Markdown 源码',
      '',
      () => setMarkdownMode(focusedGroup.value, 'source'),
      active.value?.language !== 'markdown' || !!fragmentRequest.current,
    ],
    ['工程文件树', '', () => switchPane('files')],
    ['源代码管理', '', () => switchPane('git')],
    ['通知', '', toggleNotifications],
    ['问题', 'Ctrl+Shift+M', toggleProblems],
    [terminalVisible.value ? '隐藏终端' : '显示终端', 'Ctrl+`', toggleTerminal],
    ['查找工程文件', 'Ctrl+P', () => openSearch('file')],
    [
      '工作台设置',
      'Ctrl+,',
      () => openSettings(document.querySelector('[data-menu="视图"]')),
    ],
  ],
  转到: [
    ['返回上一个代码位置', 'Alt+←', () => queueCodeHistory(-1), !codeBack.value.length],
    ['前进到下一个代码位置', 'Alt+→', () => queueCodeHistory(1), !codeForward.value.length],
    ['工程符号搜索…', 'Ctrl+T', openSymbols, !root.value],
    [active.value?.pdf ? 'PDF 目录' : '当前文件大纲…', 'Ctrl+F12', openOutline,
      !active.value || (!active.value.pdf && previewOnly(active.value))],
    [active.value?.pdf ? '跳转到页…' : active.value?.firmware ? '跳转到地址…' : '跳转到行…', 'Ctrl+G', showLineBar, !active.value || showingImage(active.value)],
    ['跳转到定义', 'F12', definition, !active.value || !root.value || previewOnly(active.value)],
    ['跳转到实现', 'Alt+F12', implementation, !canNavigate(active.value, 'implementation')],
    ['查找引用…', 'Shift+F12', showReferences, !canNavigate(active.value, 'references')],
  ],
}))
const zoomCode = fontWheel(fontSize, 10, 26)
const encodings = ['UTF-8', 'UTF-8 BOM', 'GB18030', 'GBK', 'UTF-16 LE', 'UTF-16 BE', 'Big5', 'Shift_JIS', 'Windows-1252']
async function changeEncoding(tab, name, reopen) {
  if (!tab || tab !== activeDocument.value || tab.saving || checking.has(tab)) return
  if (reopen) {
    if (tab.dirty) throw Error('请先保存修改，再选择编码重新打开。')
    return syncFile(tab, name)
  }
  if (!tab.path) {
    tab.encoding = name
    return
  }
  if (tab.encoding === name || tab.readOnly) return
  if (await workbenchDialog.value.show({
    title: '以 ' + name + ' 保存文件？',
    detail: '将当前内容写入「' + tab.name + '」，保留原换行方式。',
    cancelLabel: '取消', confirmLabel: '转换并保存',
  }) && tabs.includes(tab)) await save(false, tab, name)
}
const pickerEntries = computed(() => {
  if (pickerMode.value === 'font') return Array.from({ length: 17 }, (_, index) => {
    const size = index + 10
    return { id: 'size' + size, label: size + ' px', category: size === fontSize.value ? '当前字号' : size === 14 ? '默认' : '',
      run: () => { fontSize.value = size } }
  })
  if (pickerMode.value === 'openEncoded') return encodings.map(name => ({
    id: name, label: name, detail: name === 'GB18030' ? '兼容 GBK' : '', run: () => openFile(name),
  }))
  if (pickerMode.value === 'encoding') {
    const tab = activeDocument.value
    if (!tab) return []
    return [
      ...(tab.path ? [{ id: 'auto', label: '自动检测并重新打开', run: () => changeEncoding(tab, 'auto', true) }] : []),
      ...[true, false].flatMap(reopen => (reopen ? !tab.path : tab.readOnly) ? [] : encodings.map(name => ({
        id: String(reopen) + name,
        label: name,
        detail: name === 'GB18030' ? '兼容 GBK' : '',
        category: reopen ? '重新打开' : '以此编码保存',
        run: () => changeEncoding(tab, name, reopen),
      }))),
    ]
  }
  if (pickerMode.value === 'indentation') {
    const tab = indentTarget.value
    if (!tab) return []
    const selected = tab.path ? indentOverrides.value.get(pathKey(tab.path)) : tab.indentationOverride
    return [
      { id: 'auto', label: '自动检测', detail: tab.detectedIndentation ? indentationLabel(tab.detectedIndentation) : '',
        category: selected ? '' : '当前设置', run: () => setIndentation(tab, null) },
      ...[false, true].flatMap(tabs => Array.from({ length: 8 }, (_, index) => {
        const setting = { tabs, width: index + 1 }
        return { id: String(tabs) + setting.width, label: indentationLabel(setting),
          category: selected?.width === setting.width && selected.tabs === tabs ? '当前设置' : '',
          run: () => setIndentation(tab, setting) }
      })),
    ]
  }
  if (pickerMode.value === 'snippets')
    return (pane.value?.listSnippets() || []).map((snippet) => ({
      ...snippet,
      run: () => pane.value?.insertSnippet(snippet.id),
    }))
  return Object.entries(menuItems.value).flatMap(([category, items]) =>
    items
      .filter(([, , run]) => run !== openCommands)
      .map(([label, shortcut, run, disabled]) => ({
        id: category + '/' + label,
        label,
        shortcut,
        run,
        disabled,
        category,
      })),
  )
})
function hoverMenu(event, label) {
  if (event.pointerType === 'mouse' && menu.value && menu.value !== '主题') menu.value = label
}
function chooseTheme(value) {
  appearance.value = value
  menu.value = ''
  themeTrigger.value?.focus()
}
async function focusMenu(label) {
  menu.value = label
  await nextTick()
  document.querySelector('.menu-list button:not(:disabled)')?.focus()
}
function menuKey(event) {
  if (!menu.value) return
  const items = [...document.querySelectorAll('.menu-list button:not(:disabled)')]
  const index = items.indexOf(document.activeElement)
  if (event.key === 'Escape') {
    const label = menu.value
    menu.value = ''
    document.querySelector('[data-menu="' + label + '"]')?.focus()
    event.preventDefault()
  }
  if (menu.value !== '主题' && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    const labels = Object.keys(menuItems.value)
    const offset = event.key === 'ArrowRight' ? 1 : -1
    const target = labels[(labels.indexOf(menu.value) + offset + labels.length) % labels.length]
    event.preventDefault()
    focusMenu(target)
  }
  if (['ArrowDown', 'ArrowUp'].includes(event.key) && items.length) {
    event.preventDefault()
    const down = event.key === 'ArrowDown'
    const target =
      index < 0
        ? down
          ? 0
          : items.length - 1
        : (index + (down ? 1 : -1) + items.length) % items.length
    items[target].focus()
  }
}
function hotkey(event) {
  const browserKey = event.key === 'BrowserBack' || event.key === 'BrowserForward'
  const historyShortcut = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
    ['ArrowLeft', 'ArrowRight'].includes(event.key) && !event.target?.closest?.('.terminal-host')
  if (!event.isComposing && (browserKey || historyShortcut)) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) queueCodeHistory(['BrowserBack', 'ArrowLeft'].includes(event.key) ? -1 : 1, 'keyboard')
    return
  }
  if (
    applyingRootRemoval.value ||
    event.isComposing ||
    event.keyCode === 229 ||
    document.querySelector('dialog[open]:not(.tab-switcher)')
  )
    return
  if (switcher.value?.open) {
    if (event.key === 'Tab' || ['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) {
      event.preventDefault()
      if (event.key === 'Enter') pickSwitch()
      else if (event.key === 'Escape') switcher.value.close()
      else moveSwitch(event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey) ? -1 : 1)
    }
    return
  }
  if (event.key === 'Escape' && codeMenu.value) {
    closeCodeMenu()
    event.preventDefault()
    return
  }
  if (event.key === 'Escape' && activeId.value && focusedGroup.value.blameTabId === activeId.value &&
      blameRepository(active.value) && !menu.value && !tabMenu.value) {
    focusedGroup.value.blameTabId = null
    pane.value?.focus()
    event.preventDefault()
    return
  }
  if (tabMenu.value && event.key === 'Escape') {
    const anchor = tabMenu.value.anchor
    tabMenu.value = null
    anchor.querySelector('button')?.focus()
    nextTick(() => pane.value?.focus())
    event.preventDefault()
    return
  }
  if (menu.value) {
    menuKey(event)
    return
  }
  const key = event.key.toLowerCase(),
    mod = event.ctrlKey || event.metaKey
  if (mod && !event.altKey && !event.shiftKey && event.code === 'Backquote') {
    event.preventDefault()
    if (!event.repeat) toggleTerminal()
    return
  }
  if (mod && event.shiftKey && !event.altKey && key === 'm') {
    event.preventDefault()
    if (!event.repeat) toggleProblems()
    return
  }
  if (event.target?.closest?.('.terminal-host')) return
  if (event.target?.closest?.('#assistant-panel') && !(mod && key === ',')) return
  if (fragmentRequest.current && mod && !event.altKey && ['s', 'w'].includes(key)) {
    event.preventDefault()
    if (key === 's') fragmentView.value?.applyEdits()
    else safe(() => closeFragments())
    return
  }
  if (fragmentRequest.current && mod && !event.shiftKey && (key === 'f' || key === 'h')) return
  if (fragmentRequest.current && !['n', 'o', ',', 'p', 'f', 'h', 'f1'].includes(key)) return
  let action
  if (mod && !event.altKey) {
    if (key === 't' && !event.shiftKey && root.value) action = openSymbols
    if (key === 'tab') action = () => openSwitcher(event.shiftKey ? -1 : 1)
    if (key === '\\' && active.value) action = splitEditor
    if (key === 'n') action = event.shiftKey ? () => api.newWindow() : newFile
    if (key === 'o') action = event.shiftKey ? () => changeRoot() : openFile
    if (key === 's') action = () => save(event.shiftKey)
    if (key === 'w' && active.value) action = () => closeTab(active.value)
    if (key === 'g' && !event.shiftKey && active.value) action = showLineBar
    if (key === ',') action = showSettings
    if (key === 'p') action = event.shiftKey ? openCommands : () => openSearch('file')
    if (key === 'f' && event.shiftKey) action = () => openSearch('content')
    if (key === 'f' && !event.shiftKey && active.value) action = () => searchCurrentFile()
    if (key === 'h' && event.shiftKey) action = () => openSearch('content', true)
    if (key === 'h' && !event.shiftKey && active.value && !active.value.readOnly)
      action = () => searchCurrentFile(true)
  }
  if (event.target?.closest?.('.cm-content')) {
    if (key === 'f2' && !mod && !event.altKey && !event.shiftKey && canRename(active.value)) action = renameCpp
    if (event.code === 'Period' && mod && !event.altKey && !event.shiftKey && canApplyLanguageEdit(active.value, 'codeActions'))
      action = quickFixCpp
    if (event.code === 'KeyL' && event.ctrlKey && !event.metaKey && event.altKey && !event.shiftKey && canFormatDocument(active.value))
      action = () => formatDocument()
  }
  if (key === 'f1' && !mod && !event.altKey && !event.shiftKey) action = openCommands
  if (key === 'f12' && event.altKey && !mod && !event.shiftKey && canNavigate(active.value, 'implementation')) action = implementation
  if (key === 'f12' && !event.altKey && active.value) {
    if (!mod && event.shiftKey && canNavigate(active.value, 'references')) action = showReferences
    else if (!event.shiftKey) action = mod ? openOutline : definition
  }
  if (action) {
    event.preventDefault()
    safe(action)
  }
}
watch(
  () => tabs.filter((tab) => !tab.gitDiff && tab.dirty).map((tab) => tab.path),
  (paths) => api.setDirty(paths.length > 0, paths.filter(Boolean)).catch(fail),
  { flush: 'sync' },
)
watch(autoSave, (value) => localStorage.setItem('chert.autoSave', String(value)))
watch(cppFormatOnSave, (value) => localStorage.setItem('chert.cppFormatOnSave', String(value)))
watch(
  () => [
    autoSave.value,
    treeMutation.value,
    rootRemovalPending.value,
    ...tabs.flatMap((tab) => [
      tab.path,
      tab.dirty,
      tab.conflict,
      tab.missing,
      tab.saving,
      tab.state?.doc,
    ]),
  ],
  () => {
    clearTimeout(saveTimer)
    if (!autoSave.value || treeMutation.value || rootRemovalPending.value) return
    saveTimer = setTimeout(async () => {
      for (const tab of tabs) {
        if (!autoSave.value || rootRemovalPending.value) break
        if (!tab.path || !tab.dirty || tab.readOnly || tab.conflict || tab.missing || tab.saving)
          continue
        if (tab.failedAutoSave && tab.failedAutoSave === tab.state?.doc) continue
        try {
          await save(false, tab)
        } catch (error) {
          tab.failedAutoSave = tab.state?.doc
          fail(error)
        }
      }
    }, 900)
  },
)
watch(appearance, (value) => localStorage.setItem('chert.theme', value))
watch(showLineNumbers, (value) => localStorage.setItem('chert.lines', String(value)))
watch(wrapLines, (value) => localStorage.setItem('chert.wrap', String(value)))
watch(fontSize, (value) => localStorage.setItem('chert.font', String(value)))
watch(showWhitespace, (value) => localStorage.setItem('chert.whitespace', String(value)))
watch(showRuler, (value) => localStorage.setItem('chert.ruler', String(value)))
watch(rulerColumn, (value) => localStorage.setItem('chert.rulerColumn', String(value)))
watch(vimMode, (value) => localStorage.setItem('chert.vim', String(value)))
watch(showMinimap, (value) => localStorage.setItem('chert.minimap', String(value)))
watch(cppHighlighting, (value) => localStorage.setItem('chert.cppSyntaxHighlighting', String(value)))
watch(showDiagnosticErrors, (value) => localStorage.setItem('chert.diagnosticErrors', String(value)))
watch(showDiagnosticHints, (value) => localStorage.setItem('chert.diagnosticHints', String(value)))
watch(showDiagnosticWarnings, (value) => localStorage.setItem('chert.diagnosticWarnings', String(value)))
watch(showProjectTitle, (value) => localStorage.setItem('chert.projectTitle', String(value)))
watch(showStatusBar, (value) => localStorage.setItem('chert.statusBar', String(value)))
watch(
  interfaceFont,
  (value) => {
    const style = document.documentElement.style
    if (interfaceFonts[value].family)
      style.setProperty('--interface-font', interfaceFonts[value].family)
    else style.removeProperty('--interface-font')
  },
  { immediate: true },
)
watch(
  editorFont,
  (value) => {
    const style = document.documentElement.style
    if (editorFonts[value].family) style.setProperty('--editor-font', editorFonts[value].family)
    else style.removeProperty('--editor-font')
  },
  { immediate: true },
)
watch(dark, (value) => (document.documentElement.dataset.theme = value ? 'dark' : 'light'), {
  immediate: true,
})
let sessionTimer
let sessionReady = false
let stopTools
let stopSessionFlush, draftTimer
function scheduleDraftSave() {
  clearTimeout(draftTimer)
  if (sessionReady) draftTimer = setTimeout(() => flushSession().catch(fail),1800)
}
function scheduleSession() {
  if (!sessionReady) return
  clearTimeout(sessionTimer)
  sessionTimer = setTimeout(() => flushSession().catch(fail), 350)
}
async function flushSession() {
  clearTimeout(sessionTimer)
  clearTimeout(draftTimer)
  if (!sessionReady) return
  await api.saveSession({
    version: 1,
    assistantDrafts:assistantEnabled.value ? archiveDrafts(assistantCache,assistantPanel.value?.activeDrafts()) : undefined,
    focusedGroup: focusedId.value,
    recentIds: [...layout.recentIds.value],
    sidebar: sidebar.value,
    sidebarRatio: sidebarRatio.value,
    documents: tabs.filter((tab) => !tab.gitDiff).map((tab) => ({
      id: tab.id,
      path: tab.path || null,
      name: tab.name,
      version: tab.version,
      dirty: tab.dirty,
      missing: tab.missing,
      conflict: tab.conflict,
      ...(!nonText(tab) && (tab.dirty || !tab.path || tab.missing) ? { text: textOf(tab) } : {}),
    })),
    groups: layout.exportGroups(),
  })
}
watch(
  () => [
    sidebar.value,
    sidebarRatio.value,
    focusedId.value,
    ...roots.value,
    ...editorGroups.flatMap((group) => [
      group.id,
      group.weight,
      group.activeId,
      group.preview,
      ...group.ids,
      ...group.pinned,
    ]),
    ...tabs.flatMap((tab) => [
      tab.id,
      tab.path,
      tab.name,
      tab.dirty,
      tab.version,
      tab.missing,
      tab.conflict,
    ]),
  ],
  scheduleSession,
)
async function restoreSession(session, warnings, files) {
  if (!session || !Array.isArray(session.documents)) return
  const opened = new Map(files.map(file => [file.path, file]))
  const ids = new Map()
  for (const snapshot of session.documents) {
    if (!snapshot || typeof snapshot.id !== 'string') continue
    let data = { text: '' }
    let missing = false
    if (snapshot.path) {
      try {
        data = opened.get(snapshot.path) ?? await api.restoreFile(snapshot.path)
      } catch (error) {
        warnings.push(
          '恢复 ' +
            (snapshot.name || snapshot.path) +
            ' 时遇到问题。' +
            String(error.message || error),
        )
        if (typeof snapshot.text !== 'string') continue
        missing = true
        data = { path: snapshot.path, version: snapshot.version, text: '' }
      }
    }
    const tab = documentFrom(data)
    if (!tab) continue
    ids.set(snapshot.id, tab.id)
    if (!tab.path && typeof snapshot.name === 'string') {
      tab.name = snapshot.name
      const number = /^未命名 (\d+)$/.exec(tab.name)
      if (number) untitled = Math.max(untitled, Number(number[1]))
    }
    if (typeof snapshot.text === 'string' && (snapshot.dirty || !snapshot.path || missing)) {
      tab.baselineText = data.text
      tab.text = snapshot.text
      tab.dirty = !!snapshot.dirty || missing
      tab.missing = missing
      tab.conflict =
        !!snapshot.dirty &&
        !!snapshot.path &&
        !missing &&
        (!!snapshot.conflict || snapshot.version !== data.version)
      if (tab.conflict)
        warnings.push(tab.name + ' 的磁盘内容已变化。已恢复未保存的编辑，可另存为新文件。')
    }
  }
  layout.restore(session, ids)
  if (Number.isFinite(session.sidebarRatio) && session.sidebarRatio > 0 && session.sidebarRatio < 1)
    sidebarRatio.value = session.sidebarRatio
  if (['files', 'search', 'git', ''].includes(session.sidebar)) sidebar.value = session.sidebar
}
function systemChange(e) {
  systemDark.value = e.matches
}
function outside(e) {
  if (!e.target.closest('.editor-tab-menu')) tabMenu.value = null
  if (!e.target.closest('.editor-code-menu')) codeMenu.value = null
  if (!e.target.closest('.menus, .theme-control')) menu.value = ''
}
onMounted(async () => {
  stopAssistantSettings = api.onAssistantEnabled(enabled => {
    assistantEnabled.value = enabled
    if (!enabled) assistantReference.value = null
    if (!enabled) {
      assistantOpen.value = false
      keepAssistant.value = false
      assistantCache.drafts.clear()
      assistantCache.resume = null
      assistantStatus.value = ''
      assistantCache.unread.clear()
      assistantResult.value = null
      scheduleSession()
      clearTimeout(releasePanel)
    }
  })
  stopLanguages = api.onLanguagesChanged(state => { languageState.value = state })
  stopTools = api.onLanguageToolChanged(name => {
    if (name !== 'clangd') return
    compilationGeneration.value += 1
    for (const project of roots.value) if (iarProjects.value.has(project)) refreshIar(project, true)
  })
  stopTrust = api.onProjectTrustChanged(updateTrust)
  stopWorkbenchDialog = api.onWorkbenchDialog((request) => workbenchDialog.value.show(request))
  stopWatching = api.onFileChanges(filesChanged)
  stopCodeHistory = api.onCodeHistory((direction) => queueCodeHistory(direction, 'system'))
  window.addEventListener('mouseup', codeHistoryMouse, true)
  window.addEventListener('auxclick', codeHistoryMouse, true)
  window.addEventListener('focus', syncOpenFiles)
  window.addEventListener('keydown', hotkey, true)
  window.addEventListener('keyup', switchKeyUp, true)
  window.addEventListener('pointerdown', outside)
  media.addEventListener('change', systemChange)
  try {
    if (api.preloadEditor) loadEditor().catch(error => console.warn('编辑器预加载失败，将在打开时重试。', error))
    const initial = await api.initial()
    assistantEnabled.value = initial.assistantEnabled
    languageState.value = initial.languageState
    decisions.value = initial.trust
    roots.value = initial.roots || (initial.root ? [initial.root] : [])
    const warnings = [...(initial.warnings || [])]
    recent.value = initial.recent
    const files = initial.files || (initial.file ? [initial.file] : [])
    await restoreSession(initial.session, warnings, files)
    if (assistantEnabled.value) restoreDrafts(assistantCache,initial.session?.assistantDrafts,roots.value)
    for (const file of files) addFile(file)
    if (warnings.length) notify({
      tone: 'warning', title: '部分会话内容需要检查', detail: warnings.map(errorText).join('\n'),
    })
    await nextTick()
    sessionReady = true
    safe(firstTrust)
    stopSessionFlush = api.onSessionFlush(async () => {
      if (fragmentView.value?.hasPending())
        throw Error('多文件片段中有待应用的编辑。请先应用编辑或关闭片段视图。')
      await flushSession()
    })
    scheduleSession()
  } catch (e) {
    fail(e)
  }
})
onBeforeUnmount(() => {
  iarRequests.clear()
  for (const timer of iarRefreshTimers.values()) clearTimeout(timer)
  stopLanguages?.()
  stopTools?.()
  stopWorkbenchDialog?.()
  stopTrust?.()
  clearTimeout(draftTimer)
  stopSessionFlush?.()
  clearTimeout(sessionTimer)
  clearTimeout(previewTimeout)
  clearTimeout(releasePanel)
  stopAssistantSettings?.()
  stopWatching?.()
  stopCodeHistory?.()
  window.removeEventListener('mouseup', codeHistoryMouse, true)
  window.removeEventListener('auxclick', codeHistoryMouse, true)
  clearTimeout(saveTimer)
  window.removeEventListener('focus', syncOpenFiles)
  window.removeEventListener('keydown', hotkey, true)
  window.removeEventListener('keyup', switchKeyUp, true)
  window.removeEventListener('pointerdown', outside)
  media.removeEventListener('change', systemChange)
})
</script>

<template>
  <div
    class="shell"
    @wheel.capture="event => { if (event.target.closest('.cm-editor')) zoomCode(event) }"
    :inert="applyingRootRemoval"
    :class="{ 'without-status': !showStatusBar }"
    :data-file-icons="iconTheme"
    :style="{ '--code-size': fontSize + 'px' }"
  >
    <header class="appbar">
      <div class="brand"><strong>CHERT</strong></div>
      <nav class="menus" aria-label="应用菜单">
        <div v-for="(items, label) in menuItems" :key="label">
          <button
            class="menu-trigger"
            :data-menu="label"
            :class="{ opened: menu === label }"
            :aria-expanded="menu === label"
            aria-haspopup="menu"
            @click="menu = menu === label ? '' : label"
            @pointerenter="hoverMenu($event, label)"
            @keydown.down.prevent="focusMenu(label)"
          >
            {{ label }}
          </button>
          <div v-if="menu === label" class="menu-list" role="menu">
            <button
              v-for="item in items"
              :key="item[0]"
              role="menuitem"
              :disabled="!!item[3]"
              @click="safe(item[2])"
            >
              <span>{{ item[0] }}</span>
              <kbd v-if="item[1]">{{ item[1] }}</kbd>
            </button>
          </div>
        </div>
        <button class="menu-trigger" type="button" aria-haspopup="dialog"
          @click="menu = ''; aboutDialog.showModal()">关于</button>
      </nav>
      <div class="drag" @dblclick="api.maximize()"></div>
      <button v-if="root && showProjectTitle" class="project-chip" :title="roots.join('\n')"
        popovertarget="project-menu" aria-label="管理工程">
        <Folder :size="14" /><span>{{ roots.length > 1 ? roots.length + ' 个文件夹' : fileName(root) }}</span><ChevronDown :size="12"/>
      </button>
      <div id="project-menu" ref="projectMenu" popover="auto" aria-label="工程操作">
        <small>当前工程</small>
        <div class="project-row" v-for="path of roots" :key="path" :title="path">
          <Folder :size="15" /><div><strong>{{ fileName(path) }}</strong><span>{{ path }}</span></div>
          <button class="trust-control" :title="decisions[path] ? '撤销信任' : '信任工程'"
            :aria-label="(decisions[path] ? '撤销信任 ' : '信任工程 ') + fileName(path)"
            @click="projectAction(() => manageTrust(path))">
            <ShieldCheck v-if="decisions[path]" :size="15"/><ShieldAlert v-else :size="15"/>
          </button>
          <button :aria-label="'移除工程 ' + fileName(path)" title="从工作区移除，不删除文件" @click="projectAction(() => removeRoot(path))">移除</button>
        </div>
        <button class="project-row" @click="projectAction(addRoot)"><FolderOpen :size="15"/>添加文件夹…</button>
        <button class="project-row" @click="projectAction(() => changeRoot())"><Folder :size="15"/>打开工程…</button>
        <small v-if="recentProjects.length">切换到最近工程</small>
        <button v-for="path in recentProjects" :key="path" class="project-row" :title="path" @click="projectAction(() => switchProject(path))">
          <Folder :size="15"/><div><strong>{{ fileName(path) }}</strong><span>{{ path }}</span></div>
        </button>
      </div>
      <button v-if="assistantEnabled" class="theme-trigger assistant-toggle"
        :data-status="assistantStatus || assistantUnread?.state || undefined"
        :title="['Chert Agent', assistantStatus || assistantUnread?.state, assistantCache.unread.size && assistantCache.unread.size + ' 个未读会话'].filter(Boolean).join(' · ')"
        aria-label="Chert Agent" :aria-pressed="assistantOpen" @click="toggleAssistant">
        <AgentIcon :size="17" />
        <span v-if="!assistantOpen && assistantResult" class="agent-dot" aria-hidden="true"></span>
      </button>
      <div class="theme-control">
        <button
          ref="themeTrigger"
          class="theme-trigger"
          data-menu="主题"
          aria-label="切换主题"
          :title="'切换主题 · ' + currentTheme.label"
          aria-haspopup="menu"
          :aria-expanded="menu === '主题'"
          :class="{ opened: menu === '主题' }"
          @click="menu = menu === '主题' ? '' : '主题'"
          @keydown.down.prevent="focusMenu('主题')"
        >
          <component :is="currentTheme.icon" :size="17" />
        </button>
        <div v-if="menu === '主题'" class="menu-list theme-menu" role="menu" aria-label="外观主题">
          <button
            v-for="theme in themes"
            :key="theme.value"
            class="list-row"
            role="menuitemradio"
            :aria-checked="appearance === theme.value"
            @click="chooseTheme(theme.value)"
          >
            <span class="menu-caption"
              ><component :is="theme.icon" :size="15" />{{ theme.label }}</span
            >
            <Check v-if="appearance === theme.value" :size="15" class="menu-check" />
          </button>
        </div>
      </div>
      <div class="window-buttons">
        <button aria-label="最小化" title="最小化" @click="api.minimize()"><Minus /></button
        ><button aria-label="最大化或还原" title="最大化或还原" @click="api.maximize()">
          <Square /></button
        ><button aria-label="关闭窗口" title="关闭窗口" @click="api.closeWindow()"><X /></button>
      </div>
    </header>
    <div class="body" :class="{ 'sidebar-right': panelSide === 'right' }">
      <nav class="rail" aria-label="工作区导航">
        <button
          title="工程文件树"
          aria-label="工程文件树"
          :aria-pressed="!!root && sidebar === 'files'"
          @click="switchPane('files')"
        >
          <Files />
        </button>
        <button
          title="在工程中搜索（Ctrl+Shift+F）"
          aria-label="在工程中搜索"
          :aria-pressed="sidebar === 'search'"
          @click="switchPane('search')"
        >
          <Search />
        </button>
        <button
          title="源代码管理"
          aria-label="源代码管理"
          :aria-pressed="sidebar === 'git'"
          @click="switchPane('git')"
        >
          <GitBranch />
          <span v-if="!restricted && gitRepository?.status.entries.length" class="git-change-count"
            data-testid="git-change-count"
            :title="gitRepository.status.entries.length + ' 个变更文件'"
            :aria-label="gitRepository.status.entries.length + ' 个变更文件'">
            {{ gitRepository.status.entries.length > 999 ? '999+' : gitRepository.status.entries.length }}
          </span>
        </button>
        <button
          ref="terminalTrigger"
          title="集成终端（Ctrl+`）"
          aria-label="集成终端"
          :aria-pressed="terminalVisible"
          @click="toggleTerminal"
        >
          <TerminalIcon />
        </button>
        <button
          class="rail-bottom"
          title="工作台设置"
          aria-label="工作台设置"
          @click="showSettings"
        >
          <Settings />
        </button>
      </nav>
      <ResizableSidebar
        v-if="(root && sidebar === 'files') || sidebar === 'search' || sidebar === 'git'"
        v-model="sidebarRatio"
        :reverse="panelSide === 'right'"
      >
        <FileTree
          v-if="sidebar === 'files'"
          :roots="roots"
          @remove-root="(path) => safe(() => removeRoot(path))"
          :revision="treeRevision"
          :perform="fileOperation"
          v-model:file-clipboard="fileClipboard"
          :active="active?.path"
          :git-marks="gitMarks"
          :git-ignored="gitIgnored"
          :tree-problems="treeProblems"
          @open="(path, preview) => safe(() => openPath(path, preview))"
          @error="fail"
        />
        <div v-else-if="sidebar === 'git' && restricted" class="restricted-git">
          <ShieldAlert :size="21" aria-hidden="true"/>
          <strong>Git 已暂停</strong>
          <button type="button" class="outline" @click="safe(() => manageTrust(currentProject))">信任工程…</button>
        </div>
        <GitPanel ref="gitPanel"
          :assistant-enabled="assistantEnabled"
          @reference="request => safe(() => referenceGit(request))"
          v-else-if="sidebar === 'git'"
          :roots="trustedRoots"
          :directory="gitDirectory"
          :result="gitResult"
          :refresh="refreshGit"
          :run="runGit"
          :request="requestGit"
          :busy="gitBusy"
          :error="gitFailure"
          :history-target="gitHistoryTarget"
          @open-project="safe(() => changeRoot())"
          @open-worktree="openWorktree"
          @notification="notify"
          @select-root="gitProject = $event"
          @choose-parent="useParentRepository"
          @diff="(request) => safe(() => openGitDiff(request))"
          @open-file="(path) => safe(() => openPath(path, false, gitDirectory))"
          @reveal-file="(path) => safe(() => owningRoot(path, roots) ? fileOperation('treeReveal', path) : api.gitFile(gitDirectory, path, true))"
        />
        <ProjectSearch
          v-else
          ref="searchPanel"
          v-model:mode="searchMode"
          v-model:query="activeQuery"
          v-model:include="searchOptions.include"
          v-model:exclude="searchOptions.exclude"
          v-model:case-sensitive="searchOptions.caseSensitive"
          v-model:whole-word="searchOptions.wholeWord"
          v-model:regex="searchOptions.regex"
          v-model:respect-ignore-files="searchOptions.respectIgnoreFiles"
          v-model:view="searchOptions.view"
          v-model:filters-open="searchOptions.filtersOpen"
          :roots="roots"
          :recent-files="recentSearchFiles"
          :documents="searchDocuments"
          :prepare-replacement="prepareReplacement"
          :apply-replacement="applyReplacement"
          @open-project="safe(() => changeRoot())"
          @open-file="(path, preview) => safe(() => openPath(path, preview))"
          @jump="(hit, preview) => safe(() => jumpMatch(hit, preview))"
          @snippets="(request) => safe(() => openFragments(request))"
          @error="fail"
        />
      </ResizableSidebar>
      <main>
        <ProjectSnippets
          v-if="fragmentRequest.current"
          ref="fragmentView"
          :request="fragmentRequest.current"
          :roots="roots"
          :prepare="prepareReplacement"
          :apply="applyReplacement"
          @close="closeFragments(true)"
          @jump="(hit) => safe(() => jumpFragment(hit))"
          @changed="searchPanel?.start()"
          @error="fail"
        />
        <EditorGroupLayout
          v-if="tabs.length"
          v-show="!fragmentRequest.current"
          v-slot="{ group, index, width }"
          :groups="editorGroups"
          @resize="layout.setWidths"
        >
          <section
            :id="'editor-group-' + group.id"
            :style="width == null ? undefined : { flex: '0 0 ' + width + 'px' }"
            class="editor-group"
            :data-active="focusedId === group.id"
            :aria-label="'编辑器组 ' + (index + 1)"
            @focusin="focusGroup(group)"
            @pointerdown="focusGroup(group)"
          >
            <DocumentTabs
              :group="group"
              :tabs="layout.visible(group)"
              :label="
                editorGroups.length === 1 ? '打开的文件' : '第 ' + (index + 1) + ' 组打开的文件'
              "
              :tab-label="tabLabel"
              :path-label="(path) => workspacePathLabel(path, roots)"
              @select="(tab) => activate(tab, group, group.preview === tab.id)"
              @keep="(tab) => layout.keep(tab.id)"
              @context="(event, tab) => showTabMenu(event, group, tab)"
              @close="(tab) => safe(() => closeTab(tab, group))"
              @split="splitEditor"
            >
              <template #actions><div :id="'git-diff-tools-' + group.id"></div></template>
            </DocumentTabs>
            <AgentReview v-if="byId(group.activeId)?.gitDiff?.review"
              :cpp-highlighting="cppHighlighting"
              :key="group.activeId" :review="byId(group.activeId).gitDiff.review"
              :refresh="byId(group.activeId).gitDiff.refresh" :toolbar="'#git-diff-tools-' + group.id"
              :source="editTabFor" :text-of="textOf" :confirm="request => workbenchDialog.show(request)"
              @context="(event, view) => showCodeMenu(event, view, group)"
              @select="request => safe(() => openAgentReview(request))"
              @open="path => safe(() => openPath(path))" @reviewed="reviewChanged" />
            <GitConflictView v-else-if="byId(group.activeId)?.gitDiff?.conflict"
              :key="group.activeId"
              :comparison="byId(group.activeId).gitDiff"
              :text="documentFor(byId(group.activeId)) ? textOf(documentFor(byId(group.activeId))) : ''"
              :editable="canEditConflict(byId(group.activeId))"
              :language="documentFor(byId(group.activeId))?.language"
              :cpp-highlighting="cppHighlighting"
              :unresolved="conflictIsUnresolved(byId(group.activeId).gitDiff)"
              :busy="resolvingConflict || !!gitBusy"
              @edit="(change) => safe(() => editors.get(group.id)?.applyConflictEdit(change))"
              @jump="(line) => editors.get(group.id)?.jump(line, 0)"
              @resolve="(mode) => safe(() => resolveConflict(byId(group.activeId), mode))"
              @error="fail"
              v-slot="{ decorations }"
            >
              <CodePane
                :ref="(el) => (el ? editors.set(group.id, el) : editors.delete(group.id))"
                v-bind="editorOptions(group, documentFor(byId(group.activeId)), true)"
                :view-id="group.activeId"
                content-label="合并结果编辑区"
                :conflict-decorations="decorations"
                @context="(event, view) => showCodeMenu(event, view, group)"
                @vim-save="(tab) => safe(() => save(false, tab))"
                @vim-status="group.vimStatus = $event"
                @position="group.position = $event"
                @changed="editorChanged"
                @view-change="scheduleSession"
                @error="fail"
              />
            </GitConflictView>
            <GitDiffView v-else-if="byId(group.activeId)?.gitDiff"
              :comparison="byId(group.activeId).gitDiff"
              :document="documentFor(byId(group.activeId))"
              :toolbar="'#git-diff-tools-' + group.id"
              :can-stage="canStageComparison(byId(group.activeId).gitDiff)"
              @context="(event, view) => showCodeMenu(event, view, group)"
              @stage="runGit('stage', { path: $event.path }, false, $event.directory)"
            >
              <template #default="{ mountMerge, contentLabel }">
                <CodePane
                  :key="group.activeId + (mountMerge ? ':merge' : ':single')"
                  :ref="(el) => (el ? editors.set(group.id, el) : editors.delete(group.id))"
                  v-bind="editorOptions(group, documentFor(byId(group.activeId)), true)"
                  :view-id="group.activeId"
                  :mount-merge="mountMerge"
                  :content-label="contentLabel"
                  @context="(event, view) => showCodeMenu(event, view, group)"
                  @vim-save="(tab) => safe(() => save(false, tab))"
                  @vim-status="group.vimStatus = $event"
                  @position="group.position = $event"
                  @changed="editorChanged"
                  @view-change="scheduleSession"
                  @error="fail"
                />
              </template>
            </GitDiffView>
            <template v-else-if="byId(group.activeId)">
              <EditorNavigation
                :ref="(el) => (el ? navigation.set(group.id, el) : navigation.delete(group.id))"
                :tab="byId(group.activeId)"
                :roots="roots"
                @open="
                  (path) => {
                    focusGroup(group)
                    safe(() => openPath(path))
                  }
                "
                @jump="({ line, column }) => jumpOutline(group, line, column)"
                :index-status="iarProjects.get(owningRoot(byId(group.activeId)?.path, roots))?.index?.status"
                @location="(location, origin) => safe(() => jumpSymbolLocation(group, location, origin))"
              >
                <template #actions>
                  <GitBlame v-if="!previewOnly(byId(group.activeId), group) && markdownMode(group) !== 'preview' && blameRepository(byId(group.activeId))" :key="group.activeId"
                    :line="group.position?.line || 1"
                    :column="group.position?.column || 1"
                    :pointer="group.blamePoint"
                    :caret="() => editors.get(group.id)?.cursorBounds()"
                    :opened="group.blameTabId === group.activeId && focusedId === group.id && markdownMode(group) !== 'preview'"
                    :revision="byId(group.activeId).state?.doc"
                    :repository="blameRepository(byId(group.activeId)).repository"
                    :request="(line) => blameLine(byId(group.activeId), line)"
                    @toggle="(opened) => { group.blamePoint = null; group.blameTabId = opened ? group.activeId : null; editors.get(group.id)?.focus() }"
                    @commit="showBlameCommit" @error="(error) => notify(gitProblem(error, 'blame'))" />
                  <div v-if="isTable(byId(group.activeId))" class="markdown-tools table-tools" role="group" aria-label="表格显示方式">
                    <button type="button" :aria-pressed="showingTable(group)" title="表格预览" @click="setTableSource(group, false)">
                      <Table2 :size="14" />表格
                    </button>
                    <button type="button" :aria-pressed="!showingTable(group)" title="查看和编辑原文" @click="setTableSource(group, true)">
                      <FileText :size="14" />原文
                    </button>
                  </div>
                  <div v-if="byId(group.activeId).image === 'SVG'" class="markdown-tools">
                    <button type="button"
                      aria-label="SVG 图片预览"
                      :aria-pressed="showingImage(byId(group.activeId))"
                      :title="showingImage(byId(group.activeId)) ? '查看 SVG 源码' : '预览 SVG 图片'"
                      @click="byId(group.activeId).imageSource = !byId(group.activeId).imageSource">
                      <Eye :size="15" aria-hidden="true" />
                    </button>
                  </div>
                  <div v-if="byId(group.activeId).language === 'markdown'" class="markdown-tools" role="group" aria-label="Markdown 显示方式">
                    <button
                      v-for="{ mode, label, icon } in markdownActions"
                      :key="mode"
                      type="button"
                      :aria-label="label"
                      :aria-pressed="markdownMode(group) === mode"
                      :title="markdownMode(group) === mode ? '返回 Markdown 源码' : label"
                      @click="setMarkdownMode(group, markdownMode(group) === mode ? 'source' : mode)"
                    >
                      <component :is="icon" :size="15" aria-hidden="true" />
                    </button>
                  </div>
                </template>
              </EditorNavigation>
              <form
                v-if="lineBar && group.id === focusedId"
                class="goto-bar"
                @submit.prevent="submitLine"
                @keydown.esc.prevent="dismissLineBar"
              >
                <label for="jump-line">跳转到行</label
                ><input
                  id="jump-line"
                  v-model="lineInput"
                  autocomplete="off"
                  @input="lineError = ''"
                />
                <button type="submit" class="primary">跳转</button
                ><span :role="lineError ? 'alert' : undefined">{{
                  lineError || '行号或行号:列号'
                }}</span>
                <button
                  type="button"
                  title="关闭"
                  aria-label="关闭行号输入"
                  @click="dismissLineBar"
                >
                  <X :size="15" />
                </button>
              </form>
              <PdfPreview
                v-if="byId(group.activeId).pdf"
                :key="group.activeId"
                :ref="(view) => view ? pdfViews.set(group.id, view) : pdfViews.delete(group.id)"
                :group="group"
                :tab="byId(group.activeId)"
                @position="scheduleSession"
              />
              <FirmwarePreview
                v-else-if="byId(group.activeId).firmware"
                :key="group.activeId"
                :ref="(view) => view ? firmwareViews.set(group.id, view) : firmwareViews.delete(group.id)"
                :tab="byId(group.activeId)"
              />
              <ImagePreview
                v-else-if="showingImage(byId(group.activeId))"
                :key="group.activeId"
                :path="byId(group.activeId).path"
                :name="byId(group.activeId).name"
                :format="byId(group.activeId).image"
                :revision="byId(group.activeId).fileRevision"
                :missing="byId(group.activeId).missing"
                :draft="byId(group.activeId).image === 'SVG' && byId(group.activeId).dirty
                  ? textOf(byId(group.activeId)) : null"
              />
              <TablePreview
                v-else-if="showingTable(group)"
                :key="group.activeId"
                :ref="(view) => view ? tableViews.set(group.id, view) : tableViews.delete(group.id)"
                :group="group"
                :tab="byId(group.activeId)"
                @source="(line) => line ? place(byId(group.activeId), line - 1, 0) : setTableSource(group, true)"
              />
              <MarkdownLayout v-else :mode="markdownMode(group)" :controls="'markdown-source-' + group.id">
                <CodePane
                  :ref="(el) => (el ? editors.set(group.id, el) : editors.delete(group.id))"
                  v-bind="editorOptions(group, byId(group.activeId))"
                  :find-definition="findDefinition"
                  :hover-symbol="hoverCppSymbol"
                  :complete-cpp="completeCpp"
                  :signature-cpp="signatureCpp"
                  :hint-cpp="hintCpp"
                  @definition="(position, pending) => safe(() => definition(position, pending, group, byId(group.activeId)))"
                  @context="(event, view) => showCodeMenu(event, view, group, byId(group.activeId))"
                  @vim-save="(tab) => safe(() => save(false, tab))"
                  @vim-status="
                    (mode) => {
                      group.vimStatus = mode
                    }
                  "
                  @position="(position) => { group.position = position; group.blamePoint = null }"
                  @changed="editorChanged"
                  @view-change="scheduleSession"
                  @error="fail"
                />
                <template #preview>
                  <MarkdownPreview
                    :key="group.activeId"
                    :path="byId(group.activeId).path"
                    :document="textOf(byId(group.activeId))"
                    :location="group.markdownLocation"
                    @link="(path, anchor) => safe(() => followMarkdown(group, path, anchor))"
                    @error="fail"
                  />
                </template>
              </MarkdownLayout>
            </template>
          </section>
        </EditorGroupLayout>
        <div v-else v-show="!fragmentRequest.current" class="welcome">
          <section class="welcome-content" :class="{ 'welcome-compact': welcomeProjects.length < 2 }">
            <div class="welcome-title">
              <img class="mark" :src="flintMark" alt="" />
              <h1>欢迎使用 Chert</h1>
            </div>
            <div class="welcome-panel">
              <div class="welcome-actions" role="group" aria-label="开始">
                <button class="start-action primary" @click="safe(() => changeRoot())">
                  <FolderOpen />打开工程<ChevronRight />
                </button>
                <button class="start-action" @click="safe(openFile)">
                  <FileText />打开文件<kbd>Ctrl + O</kbd>
                </button>
                <button class="start-action" @click="newFile">
                  <FilePlus2 />新建文件<kbd>Ctrl + N</kbd>
                </button>
              </div>
              <section v-if="welcomeProjects.length" aria-labelledby="recent-heading">
                <h2 id="recent-heading">
                  最近工程<small v-if="welcomeProjects.length > 1" aria-hidden="true">{{ welcomeProjects.length }}</small>
                </h2>
                <div class="welcome-projects">
                  <button
                    v-for="{ path, name, parent } in welcomeProjects"
                    :key="path"
                    class="recent"
                    :title="path"
                    @click="safe(() => changeRoot(path))"
                  >
                    <Folder :size="16" />
                    <span>
                      <strong>{{ name }}</strong>
                      <small v-if="parent" dir="rtl"><bdi dir="ltr">{{ parent }}</bdi></small>
                    </span>
                  </button>
                </div>
              </section>
            </div>
          </section>
        </div>
        <ProblemsPanel
          v-if="problemsOpen"
          :assistant-enabled="assistantEnabled"
          @reference="(group, item) => safe(() => referenceDiagnostic(group, item))"
          ref="problemsPanel"
          :groups="problemGroups"
          v-bind="problemCounts"
          :show-errors="showDiagnosticErrors"
          :show-warnings="showDiagnosticWarnings"
          :request-fixes="requestDiagnosticFixes"
          @hide="toggleProblems"
          @reveal="(path, item) => safe(() => jumpSymbolLocation(focusedGroup, { path, ...item }))"
        />
        <TerminalPanel
          v-if="terminalOpened"
          :assistant-enabled="assistantEnabled"
          @reference="(...args) => safe(() => addContext(...args))"
          :visible="terminalVisible"
          :directory="currentProject"
          :allow-tools="allowTools"
          :dark="dark"
          @open-project="safe(() => changeRoot())"
          @hide="toggleTerminal"
        />
      </main>
      <AssistantPanel v-if="assistantEnabled && keepAssistant" ref="assistantPanel" :roots="trustedRoots" :cache="assistantCache"
        :iar-projects="iarProjects" @select-iar="selectIarCompilation"
        @draft-change="scheduleDraftSave" @status="assistantStatus=$event" @notice="assistantNotice" @finished="assistantFinished"
        @forget="session => safe(() => closeTabs(editorGroups.flatMap(group =>
          layout.visible(group).filter(tab => tab.gitDiff?.review?.session === session).map(tab => [group, tab]))))"
        @review="request => safe(() => openAgentReview(request))"
        :initial-project="restricted ? trustedRoots[0] : currentProject" :visible="assistantOpen"
        :reference="assistantReference" :open-document="editTabFor" @referenced="assistantReference = null"
        :document="restricted ? null : active?.sourceDocument || active" :editor-state="tab => pane?.stateFor(tab)"
        @open-file="(path,line,column) => safe(() => line ? jumpSymbolLocation(focusedGroup, { path, line:line-1, column:column-1 }) : openPath(path))"
        @open-project="safe(() => changeRoot())"
        @hide="assistantReference = null; assistantOpen = false" />
    </div>
    <footer v-if="showStatusBar">
      <span
        ><i class="status-dot"></i
        >{{
          finding
            ? '正在查找定义…'
            : activeDocument?.missing
              ? '磁盘文件已移除'
              : activeDocument?.conflict
                ? '外部修改冲突'
                : active?.readOnly
                  ? '只读'
                  : '就绪'
        }}</span
      >
      <button v-if="restricted" class="restricted-mode" type="button" :title="'管理工程信任 · ' + currentProject"
        @click="safe(() => manageTrust(currentProject))"><ShieldAlert :size="14"/>受限模式</button>
      <GitStatus
        @merge="safe(mergeBranch)"
        v-if="gitRepository && !restricted"
        :directory="gitDirectory"
        :status="gitRepository.status"
        :request="requestGit"
        :run="runGit"
        :busy="gitBusy"
        :feedback="gitFeedback"
        @notification="notify"
      />
      <div class="spacer"></div>
      <span v-if="activeDocument && !previewOnly(activeDocument) && vimMode && focusedGroup.vimStatus"
        >Vim · {{ focusedGroup.vimStatus }}</span
      >
      <span v-if="showingImage(activeDocument)">{{ activeDocument.image }} · 图片</span>
      <span v-else-if="activeDocument?.pdf">PDF</span>
      <template v-else-if="showingTable(focusedGroup)">
        <span>{{ activeDocument.eol }}</span>
        <button class="indentation-status" type="button" title="选择文件编码" @click="openPicker('encoding')">{{ activeDocument.encoding }}</button>
        <span>{{ activeDocument.path.slice(-3).toUpperCase() }}</span>
      </template>
      <template v-else-if="activeDocument && !activeDocument.firmware"
        ><span>行 {{ pos.line }}，列 {{ pos.column }}</span
        ><button type="button" class="indentation-status" aria-label="设置文件缩进"
          :title="indentationFor(activeDocument) ? '设置当前文件的缩进' : '自动缩进 · 格式化时读取工程样式'"
          @click="openIndentation">{{ indentationLabel(indentationFor(activeDocument) ?? defaultIndentation) }}</button
        ><span>{{ activeDocument.eol }}</span
        ><button class="indentation-status" type="button" title="选择文件编码" @click="openPicker('encoding')">{{ activeDocument.encoding }}</button
        ><button class="indentation-status" type="button" title="代码字号 · Ctrl + 滚轮" @click="openPicker('font')">{{ fontSize }} px</button
        ><span>{{ languages[activeDocument.language].label }}</span>
      </template>
      <button v-if="compileStatus" type="button" class="compilation-status"
        :class="{ 'compilation-warning': compileStatus.warning }" :title="compileStatus.title"
        :aria-label="compileStatus.group ? '查看语言工具' : iarStatusProject ? compileStatus.label : '查看 C/C++ 编译配置'"
        @click="openCompilationStatus">
        <span role="status">{{ compileStatus.label }}</span>
      </button>
      <button v-if="missingHeaders.length" type="button" class="compilation-status compilation-warning"
        :title="missingHeaderTitle" @click="showCppSettings">缺少头文件 · {{ missingHeaders.length }}</button>
      <button v-if="showDiagnostics" ref="problemsTrigger" type="button" class="problems-trigger" aria-label="问题"
        :aria-expanded="problemsOpen" aria-controls="chert-problems" :aria-description="problemCountLabel"
        :title="'问题 · ' + problemCountLabel" @click="toggleProblems">
        <span v-if="showDiagnosticErrors" :data-severity="problemCounts.errors ? 'error' : undefined"><CircleAlert :size="13" />{{ problemCounts.errors }}</span>
        <span v-if="showDiagnosticWarnings" :data-severity="problemCounts.warnings ? 'warning' : undefined"><TriangleAlert :size="13" />{{ problemCounts.warnings }}</span>
        <span v-if="problemCounts.hints" data-severity="hint"><Info :size="13" />{{ problemCounts.hints }}</span>
      </button>
      <button ref="notificationButton" type="button" class="notifications-trigger" title="通知" aria-label="通知"
        :aria-expanded="notificationsOpen" aria-controls="workbench-notifications" @click="toggleNotifications">
        <Bell :size="14" aria-hidden="true" />
        <i v-if="unreadNotice" aria-label="有未读通知"></i>
      </button>
    </footer>
    <WorkbenchNotifications :items="notifications" :preview="notificationPreview"
      :open="notificationsOpen" :status-bar="showStatusBar"
      @close="toggleNotifications" @hide-preview="hideNotification"
      @remove="removeNotification" @clear="clearNotifications" />
    <IarTargetPrompt
      v-if="iarPrompt"
      :key="iarPrompt.root"
      :project="iarPrompt"
      :direct="requestedIarPrompt === iarPrompt.root"
      @choose="selectIarCompilation(iarPrompt.root, $event)"
      @dismiss="dismissIarPrompt(iarPrompt.root)"
    />
    <div
      v-if="tabMenu"
      class="editor-tab-menu menu-list"
      role="menu"
      aria-label="标签操作"
      :style="{ left: tabMenu.x + 'px', top: tabMenu.y + 'px' }"
      @keydown="tabMenuKey"
    >
      <template v-for="row in tabMenuRows" :key="row.label">
        <hr v-if="row.divider" />
        <button role="menuitem" :disabled="row.disabled" @click="runTabMenu(row.action)">
          {{ row.label }}
        </button>
      </template>
    </div>
    <div v-if="codeMenu" class="editor-code-menu menu-list" role="menu" aria-label="代码编辑操作"
      :style="{ left: codeMenu.x + 'px', top: codeMenu.y + 'px' }" @keydown="tabMenuKey">
      <template v-for="row in codeMenuRows" :key="row.label">
        <hr v-if="row.divider" />
        <button role="menuitem" :disabled="row.disabled" @click="closeCodeMenu(row.action)">
          <span>{{ row.label }}</span><kbd v-if="row.shortcut">{{ row.shortcut }}</kbd>
        </button>
      </template>
    </div>
    <dialog ref="aboutDialog" class="about-chert" aria-labelledby="about-title">
      <form method="dialog">
        <button type="submit" aria-label="关闭关于" autofocus><X :size="16" /></button>
      </form>
      <img :src="flintMark" alt="" width="64" height="64" />
      <h2 id="about-title">关于 {{ productName }}</h2>
      <dl>
        <div><dt>版本</dt><dd>{{ version }} · 正式版</dd></div>
        <div><dt>作者</dt><dd>{{ author }}</dd></div>
      </dl>
    </dialog>
    <dialog
      ref="switcher"
      tabindex="-1"
      class="tab-switcher"
      aria-label="切换标签"
      @click="
        (event) => {
          if (event.target === switcher) switcher.close()
        }
      "
      @close="releaseToSwitch = false"
    >
      <h2><PanelsTopLeft :size="17" />切换标签</h2>
      <div role="listbox" aria-label="打开的标签">
        <button
          v-for="(id, index) in switchEntries"
          :key="id"
          class="list-row"
          role="option"
          :aria-selected="index === switchIndex"
          @click="pickSwitch(id)"
          @pointermove="switchIndex = index"
        >
          <FileText :size="16" /><span
            >{{ byId(id)?.name
            }}<small v-if="byId(id)?.path">{{
              workspacePathLabel(byId(id).path, roots)
            }}</small></span
          >
          <i v-if="byId(id)?.dirty" class="dirty" aria-label="已修改"></i>
        </button>
      </div>
    </dialog>
    <WorkbenchDialog ref="workbenchDialog" />
    <CppRenameDialog :request="cppRename" @close="cppRename = null" @return-focus="pane?.focus()" />
    <CommandPicker
      ref="picker"
      :title="pickerMode === 'openEncoded' ? '选择编码打开' : pickerMode === 'encoding' ? '文件编码' : pickerMode === 'font' ? '代码字号' : pickerMode === 'symbols' ? '工程符号搜索' : pickerMode === 'indentation' ? '文件缩进' : pickerMode === 'snippets' ? '插入代码片段' : '命令面板'"
      :search-scope="pickerMode === 'symbols' ? toolchains[languageGroup(symbolLanguage)]?.label ?? languages[symbolLanguage].label : undefined"
      :load-entries="pickerMode === 'symbols' ? searchSymbols : undefined"
      :search-revision="pickerMode === 'symbols' ? symbolSearchRevision : undefined"
      :search-label="pickerMode === 'openEncoded' || pickerMode === 'encoding' ? '搜索编码' : pickerMode === 'font' ? '选择字号' : pickerMode === 'symbols' ? '搜索工程符号' : pickerMode === 'indentation' ? '搜索缩进方式' : pickerMode === 'snippets' ? '搜索代码片段' : '搜索命令'"
      :entries="pickerEntries"
      @choose="(entry) => safe(entry.run)"
      @return-focus="pane?.focus()"
    />
    <component
      v-if="settingsDialog"
      :is="settingsDialog"
      ref="settings"
      :active-language="activeDocument?.language"
      :diagnostics="allDiagnostics"
      v-model:appearance="appearance"
      v-model:font-size="fontSize"
      v-model:line-numbers="showLineNumbers"
      v-model:wrap="wrapLines"
      v-model:auto-save="autoSave"
      v-model:cpp-format-on-save="cppFormatOnSave"
      v-model:show-whitespace="showWhitespace"
      v-model:show-ruler="showRuler"
      v-model:ruler-column="rulerColumn"
      v-model:vim-mode="vimMode"
      v-model:show-minimap="showMinimap"
      v-model:cpp-highlighting="cppHighlighting"
      v-model:dim-inactive-code="dimInactiveCode"
      v-model:type-hints="typeHints"
      v-model:parameter-hints="parameterHints"
      v-model:show-diagnostic-errors="showDiagnosticErrors"
      v-model:show-diagnostic-warnings="showDiagnosticWarnings"
      v-model:show-diagnostic-hints="showDiagnosticHints"
      :compile-projects="compileProjects"
      :choosing-database="choosingDatabase"
      @choose-database="browseCompileDatabase"
      @select-iar="selectIarCompilation"
      @set-database="setCompileDatabase"
      @reload-database="reloadCompileDatabase"
      v-model:editor-font="editorFont"
      v-model:interface-font="interfaceFont"
      v-model:icon-theme="iconTheme"
      v-model:panel-side="panelSide"
      v-model:show-project-title="showProjectTitle"
      v-model:show-status-bar="showStatusBar"
      :assistant-enabled="assistantEnabled"
      @update:assistant-enabled="value => safe(() => api.enableAssistant(value))"
    />
  </div>
</template>

<style>
.theme-trigger.assistant-toggle { position:relative; }
.agent-dot {
  position:absolute; top:4px; right:4px; width:5px; height:5px; border-radius:50%;
  background:var(--primary); box-shadow:0 0 0 1px var(--bar); pointer-events:none;
}
.markdown-tools {
  display: flex;
  flex: none;
  align-items: center;
  gap: 3px;
  margin-inline-start: auto;
  padding-inline-start: 5px;
  border-inline-start: 1px solid var(--fine);
}
.markdown-tools button {
  display: grid;
  place-items: center;
  width: 25px;
  height: 23px;
  padding: 0;
  border-radius: 5px;
  color: var(--muted);
}
.markdown-tools.table-tools button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: auto;
  white-space: nowrap;
  padding-inline: 7px;
  font-size: 12px;
}
.markdown-tools button:hover {
  color: var(--accent-text);
  background: var(--hover);
}
.markdown-tools button[aria-pressed='true'] {
  color: var(--accent-text);
  background: var(--selected);
}
.editor-grid {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.editor-group {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.editor-group .documents {
  flex: 1;
}
.editor-group .tabs {
  justify-content: space-between;
}
.editor-group[data-active='false'] .tab-current {
  color: var(--muted);
  box-shadow: none;
}
.tab-pinned > button:first-child > svg {
  color: var(--accent-text);
  flex: none;
}
.group-split {
  display: grid;
  place-items: center;
  width: 27px;
  height: 27px;
  flex: none;
  margin-inline: 2px 6px;
  color: var(--muted);
  border-radius: 5px;
}
.group-split:hover {
  color: var(--accent-text);
  background: var(--hover);
}
.editor-tab-menu.menu-list, .editor-code-menu.menu-list {
  position: fixed;
  z-index: 12;
  min-width: 176px;
  max-height: calc(100vh - 8px);
  overflow: auto;
}
.editor-code-menu.menu-list { min-width: 220px; }
.editor-code-menu button { justify-content: space-between; gap: 16px; }
.tab-switcher {
  padding: 12px;
  width: min(420px, 86vw);
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel);
  color: var(--text);
  box-shadow: 0 12px 44px #0003;
}
.tab-switcher::backdrop {
  background: #08122238;
}
.tab-switcher h2 {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 14px;
  margin: 3px 5px 10px;
  color: var(--title);
}
.tab-switcher [role='listbox'] {
  max-height: 45vh;
  overflow: auto;
}
.tab-switcher button {
  width: 100%;
  display: flex;
  align-items: center;
  text-align: start;
  padding: 6px 9px;
  gap: 9px;
  border-radius: 6px;
}
.tab-switcher button span,
.tab-switcher button small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tab-switcher button small {
  color: var(--muted);
  margin-top: 2px;
  font-size: 11px;
}
</style>
