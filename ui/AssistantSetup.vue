<script setup>
import MicaSelect from './MicaSelect.vue'
import { DEFAULT_CHAT_FONT_SIZE } from './workbenchPreferences.js'
import { logos } from './assistantAgents.js'
import MicaCheckbox from './MicaCheckbox.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowRight, Check, CheckCircle2, ChevronLeft, ChevronRight, Download, ExternalLink, FileCheck2, RefreshCw, Terminal, Trash2, Copy } from '@lucide/vue'
import { errorText } from './noticeMessage.js'

const accessChoices = [
  { value: 'ask', label: '请求批准' },
  { value: 'auto', label: '替我批准' },
  { value: 'full', label: '完全访问' },
]
const props = defineProps({ agent: String, configured: Boolean, access: String, canSetAccess: Boolean, accessError: String })
const fontSize = defineModel('fontSize', { type: Number })
const foldProcess = defineModel('foldProcess', { type: Boolean })
const emit = defineEmits(['finish', 'cancel', 'access', 'cli-changed'])
const pending = ref('')
const info = ref(null)
const selected = ref(props.agent)
const choice = computed(() => info.value?.choices.find(item => item.agent === selected.value))
const configuring = computed(() => selected.value === 'deepseek' && pending.value === 'loginCli')
const canVerify = computed(() => selected.value === 'deepseek' && !skill.value && choice.value?.path)
const checks = ref(null)
const verifying = ref(false)
const showBalances = ref(false)
let verification = 0
let returnTimer
let disposed = false
const skill = ref(false)
const warning = ref('')
const copied = ref(false)
const loggedIn = ref('')
const justInstalled = ref('')
const update = ref('')
const notice = ref('')
const progress = ref(null)
const api = window.chert
const request = action => api.assistant({ action, agent: selected.value })
const working = computed(() => ['installCli','checkCli','removeCli','loginCli'].includes(pending.value))
const percent = computed(() => progress.value?.total ? Math.floor(progress.value.received * 100 / progress.value.total) : null)
const size = bytes => (bytes / 1048576).toFixed(1) + ' MiB'
let unsubscribe

function resetChecks() {
  clearTimeout(returnTimer)
  verification++
  verifying.value = false
  checks.value = null
  showBalances.value = false
}

async function verify() {
  if (disposed || !canVerify.value || (pending.value && !configuring.value)) return
  resetChecks()
  const current = verification
  verifying.value = true
  warning.value = ''
  try {
    const result = await request('verifyDeepSeek')
    if (verification === current) checks.value = result
  } catch (error) {
    if (verification === current) warning.value = errorText(error)
  } finally {
    if (verification === current) verifying.value = false
  }
}

function returned() {
  if (!configuring.value) return
  clearTimeout(returnTimer)
  returnTimer = setTimeout(verify, 300)
}

async function openKeys() {
  try { await request('openDeepSeekKeys') }
  catch (error) { warning.value = errorText(error) }
}

watch(canVerify, available => {
  if (available) verify()
  else resetChecks()
})

function select(agent) {
  selected.value = agent
  warning.value = notice.value = update.value = ''
  copied.value = false
}

function description(item) {
  if (item.broken) return '需要修复'
  if (item.path) return '已安装'
  return info.value?.supported ? '未安装' : '暂不支持'
}

async function copyDeviceCode() {
  const code = progress.value?.deviceCode
  if (!code) return
  try {
    await api.writeClipboardText(code)
    copied.value = true
  } catch (error) { warning.value = errorText(error) }
}

async function run(action, enterprise = false) {
  if (pending.value) return
  const initial = !info.value
  pending.value = action
  copied.value = false
  progress.value = null
  warning.value = notice.value = ''
  try {
    if (action === 'setup') {
      info.value = await request(action)
      update.value = loggedIn.value = justInstalled.value = ''
      const available = info.value.choices.filter(item => item.path && item.chat)
      if (initial && !props.configured && !choice.value?.path && available.length === 1) select(available[0].agent)
    } else if (action === 'installSkill') {
      const result = await request(action)
      if (result.cancelled) return
      info.value.skill = result
      if (result.installed && !props.configured) emit('finish', selected.value)
    } else if (action === 'loginCli') {
      const result = await api.assistant({action, agent:selected.value, enterprise})
      if (result.loggedIn) loggedIn.value = selected.value
      if (configuring.value && progress.value) verify()
    } else {
      const result = await request(action)
      if (result.cancelled) return
      if (action === 'checkCli') {
        update.value = result.upToDate ? '' : result.version
        if (result.upToDate) notice.value = '已是最新版本'
      } else {
        if (selected.value === props.agent) emit('cli-changed')
        select(selected.value)
        justInstalled.value = result.installed ? selected.value : ''
        loggedIn.value = ''
      }
      info.value = await request('setup')
    }
  } catch (error) { warning.value = errorText(error) }
  finally { pending.value = ''; progress.value = null }
}
function cancel() {
  request('cancelSetup').catch(error => { warning.value = errorText(error) })
}
onMounted(() => {
  window.addEventListener('focus', returned)
  unsubscribe = api.onAssistantEvent(event => {
    if (event.type === 'cliProgress' && event.agent === selected.value && working.value) progress.value = event
  })
  run('setup')
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('focus', returned)
  unsubscribe?.()
  if (working.value || verifying.value) cancel()
  resetChecks()
})
</script>

<template>
  <div class="wizard" :class="{ 'agent-preferences': configured }">
    <div class="wizard-content">
      <template v-if="configured">
        <button class="return" :disabled="!!pending" @click="emit('cancel')"><ChevronLeft />返回对话</button>
        <h2>对话</h2>
        <section class="preference-group">
          <div class="setting">
            <span title="Ctrl + 滚轮">对话字号</span>
            <div class="font-adjust">
              <button aria-label="减小助手字号" :disabled="fontSize <= 11" @click="fontSize--">−</button>
              <button aria-label="恢复助手默认字号" title="恢复默认字号" @click="fontSize = DEFAULT_CHAT_FONT_SIZE">{{ fontSize }} px</button>
              <button aria-label="增大助手字号" :disabled="fontSize >= 24" @click="fontSize++">+</button>
            </div>
          </div>
          <label class="setting">完成后折叠处理过程
            <MicaCheckbox :checked="foldProcess" @change="foldProcess = $event" />
          </label>
          <label class="setting" v-if="agent !== 'trae'">当前助手权限
            <MicaSelect aria-label="当前助手权限" :disabled="!canSetAccess" :model-value="access"
              :options="accessChoices" @update:model-value="emit('access', $event)" />
          </label>
          <p class="warning" v-if="accessError" role="alert">{{ accessError }}</p>
        </section>
        <div class="setting skill-setting" v-if="info?.skill">
          <span>Chert 工作台技能</span>
          <small v-if="info.skill.installed"><Check/>已安装</small>
          <button v-else-if="!info.skill.conflict && !info.skill.error" :disabled="!!pending" @click="run('installSkill')">安装技能</button>
          <small v-else>{{ info.skill.error || '已保留同名技能' }}</small>
        </div>
      </template>
      <div v-else class="progress"><span></span><span :class="{next:skill}"></span></div>
      <template v-if="!skill">
        <header><h2>{{ configured ? '助手与工具' : '选择助手' }}</h2>
          <button title="重新检测" aria-label="重新检测" :disabled="!!pending" @click="run('setup')"><RefreshCw /></button>
        </header>
        <p v-if="!info">正在检测本机 CLI…</p>
        <div class="choices">
          <button v-for="item in info?.choices" :key="item.agent" class="choice"
            :aria-pressed="selected === item.agent" :disabled="!!pending" @click="select(item.agent)">
            <img v-if="logos[item.agent]" class="avatar" :data-provider="item.agent" :src="logos[item.agent]" alt="">
            <Terminal v-else class="avatar" />
            <strong>{{ item.label }}</strong>
            <small :title="[item.version, item.path, item.error].filter(Boolean).join('\n')">{{ description(item) }}</small>
            <CheckCircle2 v-if="selected === item.agent" />
          </button>
        </div>
        <template v-if="choice">
          <div v-if="working" class="transfer" role="status">
            <div class="line">
              <span>{{ progress?.stage || (configuring ? '正在打开配置页…' : pending === 'loginCli' ? '等待浏览器授权…' : '准备中…') }}</span>
              <small v-if="progress?.received">{{ percent === null ? size(progress.received) : percent + '%' }}</small>
              <button @click="cancel">{{ configuring && progress ? '关闭配置页' : '取消' }}</button>
            </div>
            <div v-if="progress?.deviceCode" class="device">
              <span>设备码</span><code>{{ progress.deviceCode }}</code>
              <button @click="copyDeviceCode" :aria-label="copied ? '已复制' : '复制设备码'"><Check v-if="copied"/><Copy v-else/></button>
            </div>
            <p v-if="configuring && progress" class="hint">在网页的「设置 → 模型」中保存后，切回 Chert 自动验证。网页的绿点只表示已填写。</p>
            <p v-if="pending === 'loginCli' && selected === 'cursor'" class="hint">保留登录页。如需邮件确认，请在同一浏览器窗口的新标签页中打开最新邮件的链接。</p>
            <progress v-if="pending === 'installCli'" :value="percent ?? undefined" max="100" />
          </div>
          <div v-else :class="{ 'cli-actions': configured }">
            <div class="line">
              <small v-if="choice.managed || !choice.path">{{ choice.managed && choice.version ? (selected === 'trae' ? '中国版 · ' : '') + choice.version : choice.source }}</small>
              <template v-if="choice.managed">
                <button v-if="choice.broken || update" @click="run('installCli')">{{ choice.broken ? '修复' : '更新至 ' + update }}</button>
                <button v-else @click="run('checkCli')">{{ notice || '检查更新' }}</button>
                <button title="移除托管版本" aria-label="移除托管版本" @click="run('removeCli')"><Trash2 /></button>
              </template>
              <button v-else-if="choice.path && info.supported" @click="run('installCli')">改用 Chert 管理</button>
            </div>
            <p v-if="selected === 'trae' && !choice.path" class="hint">云端模型需个人 Lite 及以上或企业账号。</p>
            <template v-if="choice.path && selected === 'deepseek'">
              <button v-if="!configured" class="action" @click="skill = true">下一步 <ArrowRight /></button>
            </template>
            <template v-else-if="choice.path && choice.chat">
              <button v-if="!configured && (justInstalled !== selected || loggedIn === selected)" class="action" @click="skill = true">下一步 <ArrowRight /></button>
              <div v-if="selected === 'trae' && loggedIn !== selected" class="login-options">
                <button :class="justInstalled === selected ? 'action' : 'sub'" @click="run('loginCli')"><ExternalLink/>个人登录</button>
                <button class="sub" @click="run('loginCli',true)"><ExternalLink/>企业登录</button>
              </div>
              <button v-else :class="justInstalled === selected && loggedIn !== selected ? 'action' : 'sub'" :disabled="loggedIn === selected" @click="run('loginCli')">
                <Check v-if="loggedIn === selected"/><ExternalLink v-else/>{{ loggedIn === selected ? '已登录' : '登录 ' + choice.label }}
              </button>
              <button v-if="!configured && justInstalled === selected && loggedIn !== selected" class="sub" @click="skill = true">使用已有登录</button>
            </template>
            <template v-else>
              <button v-if="info.supported && !choice.broken" class="action" @click="run('installCli')">
                <Download />安装 {{ choice.label }} CLI
              </button>
              <p v-else-if="!info.supported" class="hint">请安装本机 CLI 后重新检测。</p>
            </template>
          </div>
          <section class="deepseek-check" v-if="canVerify && (!working || configuring)" aria-label="DeepSeek 连接">
            <div role="status" aria-live="polite">
              <div v-for="(name,key) in {account:'DeepSeek 账号',api:'DeepSeek API'}" :key="key" class="check-row" :data-route="key">
                <span>{{ name }}</span>
                <strong :class="checks && (checks[key].ok ? 'valid' : 'invalid')">{{ verifying ? '验证中…' : checks?.[key].message || '未验证' }}</strong>
                <small v-if="checks?.[key].available === false">余额不足</small>
                <template v-if="showBalances">
                  <small v-for="(wallet,index) in checks?.[key].balances" :key="index">{{ wallet.name }}　{{ wallet.currency }} {{ wallet.amount }}</small>
                </template>
              </div>
            </div>
            <button v-if="checks?.account.ok || checks?.api.ok" class="link" :aria-expanded="showBalances" @click="showBalances = !showBalances">{{ showBalances ? '收起余额' : '查看余额' }}</button>
            <div class="hint">
              账号模型只需登录，无需填写密钥。
              <details :open="checks?.api.ok === false">
                <summary>如何配置 API 密钥？</summary>
                <ol>
                  <li>打开 <button class="link" @click="openKeys">DeepSeek 开放平台 <ExternalLink/></button>，点击「创建 API key」。名称可填 Chert，创建后复制完整密钥。</li>
                  <li>在「配置 DeepSeek」网页中打开「设置 → 模型 → DeepSeek API」，点铅笔图标，粘贴密钥并保存。</li>
                  <li>切回 Chert 查看验证结果。请勿将密钥发到聊天中。</li>
                </ol>
              </details>
            </div>
            <div class="check-actions">
              <button v-if="!configuring" :disabled="!!pending" @click="run('loginCli')"><ExternalLink/>配置 DeepSeek</button>
              <button :disabled="verifying || (!!pending && !configuring)" @click="verify"><RefreshCw/>验证连接</button>
            </div>
          </section>
        </template>
        <button v-if="configured && selected !== agent && choice?.path && choice.chat" class="action" :disabled="!!pending"
          @click="emit('finish', selected)">切换到 {{ choice.label }}</button>
      </template>
      <template v-else>
        <div class="skill-icon"><FileCheck2 :size="25"/></div>
        <h2>Chert 工作台技能</h2>
        <p>让助手识别编辑器选区、保护未保存的修改，并报告改动和验证结果。</p>
        <details v-if="info.skill.preview">
          <summary class="mica-disclosure">
            <ChevronRight :size="14" aria-hidden="true" />查看 SKILL.md
          </summary>
          <pre>{{ info.skill.preview }}</pre>
        </details>
        <small class="scope">{{ info.skill.error || (info.skill.conflict ? '此位置已有其他文件，已保留原文件。' :
          info.skill.installed ? '已安装 · 本机共享' : '可选 · 对本机兼容的助手和所有工程生效') }}</small>
        <button v-if="info.skill.installed || info.skill.error || info.skill.conflict" class="action"
          @click="emit('finish', selected)">开始使用 <ArrowRight /></button>
        <template v-else>
          <button class="action" :disabled="!!pending" @click="run('installSkill')">安装并开始</button>
          <button class="sub" :disabled="!!pending" @click="emit('finish', selected)">跳过，直接使用</button>
        </template>
        <button class="back" :disabled="!!pending" @click="skill = false"><ChevronLeft />上一步</button>
      </template>
      <p v-if="warning" role="alert" class="warning">{{ warning }}</p>
    </div>
  </div>
</template>

<style scoped>
.wizard { flex: 1; overflow: auto; min-height: 0; display: flex; padding: 22px clamp(12px,5%,28px); }
.wizard-content { margin: auto; width: 100%; max-width: 345px; }
.progress { display:flex; gap:4px; width:48px; margin-bottom:18px; }
.progress span { height:3px; border-radius:5px; flex:1; background:var(--primary); }
.progress span:nth-child(2):not(.next) { background:var(--line); }
header,.line,button { display:flex; align-items:center; gap:7px; }
header { justify-content:space-between; }
h2 { font-size:18px; margin:0; color:var(--title); }
p { font-size:13px; color:var(--muted); margin:6px 0 21px; line-height:1.65; }
button { border-radius:7px; color:var(--muted); padding:6px; justify-content:center; }
button:hover { background:var(--hover); color:var(--accent-text); }
button:disabled { opacity:.65; }
button :deep(svg),.login > svg { flex:none; width:15px; height:15px; }
.choices { display:grid; gap:5px; margin:14px 0 4px; }
.choice { border:1px solid transparent; text-align:left; justify-content:flex-start; width:100%; min-width:0;
 background:var(--canvas); padding:11px 10px; border-radius:9px; gap:9px; }
.choice strong { flex:1; color:var(--title); font-size:13px; }
.choice small,.line small,.scope { color:var(--muted); font-size:12px; }
.choice small { max-width:47%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.choice[aria-pressed=true] { border-color:var(--primary); background:var(--selected); color:var(--accent-text); }
.skill-icon { flex:none; display:grid; place-items:center; border-radius:10px; background:var(--agent-chip); color:var(--text); }
.choice .avatar { width:21px; height:21px; margin:0 2px; flex:none; object-fit:contain; }
.line { margin:9px 0; color:var(--muted); font-size:12px; min-height:32px; flex-wrap:wrap; }
.device { display:flex; align-items:center; gap:10px; padding:6px 10px; background:var(--canvas); border:1px solid var(--line); border-radius:8px; color:var(--muted); }
.device code { flex:1; text-align:center; font:600 15px/1.5 Consolas,monospace; letter-spacing:.08em; color:var(--title); user-select:all; }
.device button { padding:5px; }
.line > small { margin-right:auto; }
.line > button:only-child { margin-left:auto; }
.line button { color:var(--accent-text); font-size:12px; }
.transfer progress { display:block; width:100%; height:4px; accent-color:var(--primary); }
.skill-icon { width:43px; height:43px; margin-bottom:15px; }
.hint,.scope { display:block; margin:10px 0; color:var(--muted); font-size:12px; line-height:1.6; flex-wrap:wrap; }
summary { color:var(--accent-text); cursor:pointer; }
.action,.action:hover { width:100%; color:var(--action-color); background:var(--action-background); padding:10px; font-weight:600; }
.action:hover { background:var(--action-background-hover); }
.sub { margin:8px auto 0; color:var(--accent-text); }
.login-options { display:flex; justify-content:center; gap:10px; margin-top:8px; }
.login-options button { margin:0; flex:1; }
.back { margin:12px auto 0; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; background:var(--canvas); border-radius:7px; padding:12px; max-height:200px; overflow:auto; user-select:text; font:12px/1.65 Consolas,monospace; }
.warning { color:var(--diagnostic-error); overflow-wrap:anywhere; }
.wizard.agent-preferences { padding: 12px 16px 20px; }
.agent-preferences .wizard-content { margin: 0 auto; min-width: 0; max-width: 520px; }
.agent-preferences h2 { font-size: 14px; }
.agent-preferences .return { margin: 0 0 14px -6px; }
.preference-group { margin-top: 10px; padding: 0 12px; border: 1px solid var(--fine); border-radius: 10px; background: var(--canvas); }
.setting { display: flex; justify-content: space-between; align-items: center; gap: 6px 8px; min-height: 45px; flex-wrap: wrap; padding-block: 8px; }
.setting + .setting { border-top: 1px solid var(--fine); }
.font-adjust { margin-left: auto; background: var(--surface); border-radius: 6px; border: 1px solid var(--input); color: var(--text); font-size: 12px; }
.setting .mica-select { margin-left: auto; width: 100px; font-size: 12px; background: var(--surface); }
.font-adjust, .skill-setting small { display: inline-flex; align-items: center; gap: 3px; }
.font-adjust button { white-space: nowrap; flex: none; min-width: 26px; height: 26px; color: var(--text); font-variant-numeric: tabular-nums; }
.skill-setting { margin: 4px 0 12px; padding: 4px 2px 12px; border-bottom: 1px solid var(--fine); }
.skill-setting small { color: var(--muted); overflow-wrap: anywhere; }
.skill-setting svg { width: 14px; height: 14px; }
.agent-preferences .choice { padding: 9px 10px; }
.choice strong, .line small, .device code { min-width: 0; overflow-wrap: anywhere; }
.login-options { flex-wrap: wrap; }
.agent-preferences .choices { margin-top: 9px; }
.cli-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; margin-top: 10px; }
.cli-actions .line { margin: 0; gap: 5px 8px; min-width: 0; }
.cli-actions .line:has(> button:only-child) { order: 1; margin-left: auto; }
.cli-actions .sub { margin: 0; font-size: 12px; }
.cli-actions .login-options { margin-top: 0; }
.cli-actions .line > button:only-child, .cli-actions > .sub { border: 1px solid var(--fine); color: var(--text); padding: 7px 10px; }
.agent-preferences .action { margin-top: 8px; }
.deepseek-check { margin: 10px 0; padding: 12px; border: 1px solid var(--fine); border-radius: 10px; background: var(--canvas); font-size: 12px; }
.check-row { display: grid; grid-template-columns: auto 1fr; align-items: baseline; gap: 5px 10px; color: var(--text); }
.check-row + .check-row { margin-top: 10px; }
.check-row strong { text-align: right; font-weight: 500; color: var(--muted); }
.check-row .valid { color: light-dark(#187346,#77d79c); }
.check-row .invalid { color: var(--diagnostic-error); }
.check-row small { grid-column: 1 / -1; color: var(--muted); font-size: inherit; text-align: right; font-variant-numeric: tabular-nums; }
.deepseek-check .link { display: inline-flex; gap: 4px; padding: 0; color: var(--accent-text); font-size: inherit; }
.deepseek-check > .link { margin-top: 8px; }
.deepseek-check details { margin-top: 4px; }
.deepseek-check ol { margin: 6px 0; padding-left: 18px; }
.deepseek-check li + li { margin-top: 5px; }
.deepseek-check .link svg { width: 12px; height: 12px; }
.link:hover { text-decoration: underline; background: transparent; }
.check-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.check-actions button { border: 1px solid var(--fine); color: var(--text); flex: auto; padding: 6px 4px; font-size: 12px; gap: 4px; }
.check-actions button:last-child { color: var(--accent-text); }
</style>
