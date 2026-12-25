<script setup>
import codex from './chatgpt.svg'
import antigravity from './antigravity.svg'
import { onMounted, ref } from 'vue'
import { ArrowRight, Check, CheckCircle2, ChevronLeft, ExternalLink, FileCheck2, RefreshCw, Terminal, Copy } from '@lucide/vue'
import { errorText } from './noticeMessage.js'

const props = defineProps({ agent: String, configured: Boolean })
const emit = defineEmits(['finish', 'cancel'])
const pending = ref(false)
const info = ref(null)
const selected = ref(props.agent)
const skill = ref(false)
const warning = ref('')
const copied = ref(false)
const logos = { codex, antigravity }
const labels = { codex: 'Codex', antigravity: 'Antigravity' }
const login = { codex: 'codex login', antigravity: 'agy login' }
const request = action => window.chert.assistant({ action, agent: selected.value })
async function run(action) {
  if (pending.value) return
  pending.value = true
  warning.value = ''
  try {
    if (action === 'setup') {
      info.value = await request('setup')
      const available = info.value.choices.filter(item => item.path)
      if (!info.value.choices.find(item => item.agent === selected.value)?.path && available.length === 1)
        selected.value = available[0].agent
    } else if (action === 'installSkill') {
      const result = await request(action)
      if (result.cancelled) return
      info.value.skill = result
      if (result.installed) emit('finish', selected.value)
    } else if (action === 'copy') {
      await window.chert.writeClipboardText(login[selected.value])
      copied.value = true
    } else await request(action)
  } catch (error) { warning.value = errorText(error) }
  finally { pending.value = false }
}
onMounted(() => run('setup'))
</script>

<template>
  <div class="wizard">
    <div class="wizard-content">
      <div class="progress"><span></span><span :class="{next:skill}"></span></div>
      <template v-if="!skill">
        <header><h2>选择助手</h2>
          <button title="重新检测" aria-label="重新检测" :disabled="pending" @click="run('setup')"><RefreshCw /></button>
        </header>
        <p>{{ pending && !info ? '正在检测本机 CLI…' : '使用本机账号。发送消息时，助手可按所选权限操作当前工程。' }}</p>
        <button v-for="choice in info?.choices" :key="choice.agent" class="choice"
          :aria-pressed="selected === choice.agent" :disabled="pending" @click="selected = choice.agent; copied = false">
          <img class="avatar" :src="logos[choice.agent]" alt="">
          <span class="label"><strong>{{ labels[choice.agent] }}</strong>
            <small :title="choice.path || choice.error">{{ choice.path ? '已检测到' : '未检测到' }} {{ choice.agent === 'codex' ? 'codex' : 'agy' }}</small>
          </span>
          <CheckCircle2 v-if="selected === choice.agent" />
        </button>
        <template v-if="info?.choices.find(item => item.agent === selected)?.path">
          <div class="login"><Terminal /><span>还没登录？</span>
            <button title="复制登录命令" @click="run('copy')">{{ login[selected] }}<Check v-if="copied"/><Copy v-else /></button>
          </div>
          <button class="action" :disabled="pending" @click="skill = true">下一步 <ArrowRight /></button>
        </template>
        <template v-else-if="info">
          <p class="hint">安装 {{ labels[selected] }} CLI 后，重新检测即可继续。</p>
          <button class="action" :disabled="pending" @click="run('guide')">打开官方安装指南 <ExternalLink /></button>
          <button class="sub" :disabled="pending" @click="run('setup')">我已安装，重新检测</button>
        </template>
        <button v-if="configured" class="sub" :disabled="pending" @click="emit('cancel')">返回对话</button>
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
          <button class="action" :disabled="pending" @click="run('installSkill')">安装并开始</button>
          <button class="sub" :disabled="pending" @click="emit('finish', selected)">跳过，直接使用</button>
        </template>
        <button class="back" :disabled="pending" @click="skill = false"><ChevronLeft />上一步</button>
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
header,.login,button { display:flex; align-items:center; gap:7px; }
header { justify-content:space-between; }
h2 { font-size:18px; margin:0; color:var(--title); }
p { font-size:13px; color:var(--muted); margin:6px 0 21px; line-height:1.65; }
button { border-radius:7px; color:var(--muted); padding:6px; justify-content:center; }
button:hover { background:var(--hover); color:var(--accent-text); }
button:disabled { opacity:.65; }
button :deep(svg),.login > svg { flex:none; width:15px; height:15px; }
.choice { border:1px solid var(--line); text-align:left; justify-content:flex-start; width:100%; margin-bottom:10px;
 background:var(--canvas); padding:13px 12px; border-radius:11px; gap:12px; }
.label { flex:1; }
.label strong { color:var(--title); font-size:14px; }
.label small,.scope { display:block; color:var(--muted); font-size:12px; margin-top:4px; }
.choice[aria-pressed=true] { border-color:var(--primary); background:var(--selected); color:var(--accent-text); }
.skill-icon { flex:none; display:grid; place-items:center; border-radius:10px; width:33px; height:33px; font-size:17px; font-weight:700; background:var(--selected); color:var(--accent-text); }
.avatar { width:26px; height:26px; margin:0 4px; flex:none; }
.skill-icon { width:43px; height:43px; margin-bottom:15px; }
.login,.hint,.scope { margin:18px 0; color:var(--muted); font-size:12px; line-height:1.6; flex-wrap:wrap; }
.login button,summary { color:var(--accent-text); cursor:pointer; }
.action,.action:hover { width:100%; color:var(--action-color); background:var(--action-background); padding:10px; font-weight:600; }
.action:hover { background:var(--action-background-hover); }
.sub { margin:8px auto 0; color:var(--accent-text); }
.back { margin:12px auto 0; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; background:var(--canvas); border-radius:7px; padding:12px; max-height:200px; overflow:auto; user-select:text; font:12px/1.65 Consolas,monospace; }
.warning { color:var(--diagnostic-error); }
</style>
