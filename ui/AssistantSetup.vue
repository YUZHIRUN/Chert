<script setup>
import { logos } from './assistantAgents.js'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowRight, Check, CheckCircle2, ChevronLeft, Download, ExternalLink, FileCheck2, RefreshCw, Terminal, Trash2, Copy } from '@lucide/vue'
import { errorText } from './noticeMessage.js'

const props = defineProps({ agent: String, configured: Boolean })
const emit = defineEmits(['finish', 'cancel'])
const pending = ref('')
const info = ref(null)
const selected = ref(props.agent)
const choice = computed(() => info.value?.choices.find(item => item.agent === selected.value))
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

async function run(action) {
  if (pending.value) return
  const initial = !info.value
  pending.value = action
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
      if (result.installed) emit('finish', selected.value)
    } else if (action === 'loginCli') {
      if ((await request(action)).loggedIn) loggedIn.value = selected.value
    } else if (action === 'copy') {
      const { program, args } = choice.value.launch
      const literal = argument => "'" + argument.replaceAll("'", "''") + "'"
      await api.writeClipboardText('& ' + [program, ...args].map(literal).join(' '))
      copied.value = true
    } else {
      const result = await request(action)
      if (result.cancelled) return
      if (action === 'checkCli') {
        update.value = result.upToDate ? '' : result.version
        if (result.upToDate) notice.value = '已是最新版本'
      } else {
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
  unsubscribe = api.onAssistantEvent(event => {
    if (event.type === 'cliProgress' && event.agent === selected.value && working.value) progress.value = event
  })
  run('setup')
})
onBeforeUnmount(() => {
  unsubscribe?.()
  if (working.value) cancel()
})
</script>

<template>
  <div class="wizard">
    <div class="wizard-content">
      <div class="progress"><span></span><span :class="{next:skill}"></span></div>
      <template v-if="!skill">
        <header><h2>选择助手</h2>
          <button title="重新检测" aria-label="重新检测" :disabled="!!pending" @click="run('setup')"><RefreshCw /></button>
        </header>
        <p v-if="!info">正在检测本机 CLI…</p>
        <div class="choices">
          <button v-for="item in info?.choices" :key="item.agent" class="choice"
            :aria-pressed="selected === item.agent" :disabled="!!pending" @click="select(item.agent)">
            <img v-if="logos[item.agent]" class="avatar" :class="{ kimi: item.agent === 'kimi' }" :src="logos[item.agent]" alt="">
            <Terminal v-else class="avatar" />
            <strong>{{ item.label }}</strong>
            <small :title="[item.version, item.path, item.error].filter(Boolean).join('\n')">{{ description(item) }}</small>
            <CheckCircle2 v-if="selected === item.agent" />
          </button>
        </div>
        <template v-if="choice">
          <div v-if="working" class="transfer" role="status">
            <div class="line">
              <span>{{ pending === 'loginCli' ? '等待浏览器授权…' : progress?.stage || '准备中…' }}</span>
              <small v-if="progress?.received">{{ percent === null ? size(progress.received) : percent + '%' }}</small>
              <button @click="cancel">取消</button>
            </div>
            <p v-if="pending === 'loginCli' && selected === 'cursor'" class="hint">保留登录页。如需邮件确认，请在同一浏览器窗口的新标签页中打开最新邮件的链接。</p>
            <progress v-if="pending === 'installCli'" :value="percent ?? undefined" max="100" />
          </div>
          <template v-else>
            <div class="line">
              <small v-if="choice.managed || !choice.path">{{ choice.managed && choice.version ? choice.version : choice.source }}</small>
              <template v-if="choice.managed">
                <button v-if="choice.broken || update" @click="run('installCli')">{{ choice.broken ? '修复' : '更新至 ' + update }}</button>
                <button v-else @click="run('checkCli')">{{ notice || '检查更新' }}</button>
                <button title="移除托管版本" aria-label="移除托管版本" @click="run('removeCli')"><Trash2 /></button>
              </template>
              <button v-else-if="choice.path && info.supported" @click="run('installCli')">改用 Chert 管理</button>
            </div>
            <template v-if="choice.path && choice.chat">
              <button v-if="justInstalled !== selected || loggedIn === selected" class="action" @click="skill = true">下一步 <ArrowRight /></button>
              <button :class="justInstalled === selected && loggedIn !== selected ? 'action' : 'sub'" :disabled="loggedIn === selected" @click="run('loginCli')">
                <Check v-if="loggedIn === selected"/><ExternalLink v-else/>{{ loggedIn === selected ? '已登录' : '登录 ' + choice.label }}
              </button>
              <button v-if="justInstalled === selected && loggedIn !== selected" class="sub" @click="skill = true">使用已有登录</button>
            </template>
            <template v-else>
              <p v-if="!choice.chat" class="hint">目前仅支持终端使用，暂未接入聊天。</p>
              <button v-if="choice.launch" class="action" @click="run('copy')">
                <Check v-if="copied"/><Copy v-else />{{ copied ? '已复制' : '复制 PowerShell 启动命令' }}
              </button>
              <button v-else-if="info.supported && !choice.broken" class="action" @click="run('installCli')">
                <Download />安装 {{ choice.label }} CLI
              </button>
              <p v-else-if="!info.supported" class="hint">请安装本机 CLI 后重新检测。</p>
            </template>
          </template>
        </template>
        <button v-if="configured" class="sub" :disabled="!!pending" @click="emit('cancel')">返回对话</button>
      </template>
      <template v-else>
        <div class="skill-icon"><FileCheck2 :size="25"/></div>
        <h2>Chert 工作台技能</h2>
        <p>让助手识别编辑器选区、保护未保存的修改，并报告改动和验证结果。</p>
        <details v-if="info.skill.preview">
          <summary>查看 SKILL.md</summary>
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
:global(html[data-theme='dark'] .wizard .choice .avatar.kimi) { content:url('./kimi-dark.svg'); }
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
.back { margin:12px auto 0; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; background:var(--canvas); border-radius:7px; padding:12px; max-height:200px; overflow:auto; user-select:text; font:12px/1.65 Consolas,monospace; }
.warning { color:var(--diagnostic-error); overflow-wrap:anywhere; }
</style>
