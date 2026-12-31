import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Agent } from './agentProtocol.cjs'
import { readCursorUsage } from './cursorUsage.cjs'
import { readKimiLimits } from './kimiCli.cjs'
import { readDeepSeekBalance } from './deepseekCli.cjs'

type Packet = Record<string, any>
type Call = (method: string, params: object, timeout: number) => Promise<Packet>
type Model = { id: string; label: string; efforts: string[]; standard?: string; images?: boolean; fast?: boolean }
type Limit = { name: string; left: number; reset?: number }
const identifier = (value: unknown) => typeof value === 'string' && value.length <= 512 ? value.trim() : ''
const short = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 128) : ''
const array = (items: unknown): Packet[] => Array.isArray(items) ? items.filter(item => item && typeof item === 'object').slice(0, 200) : []
const resetTime = (value: number) => Number.isFinite(value) && value > 0 && value < 8e15 ? value : undefined

export function antigravityUsageError(stderr: string, timedOut: boolean) {
  if (timedOut) return '用量查询超时，请重试。'
  if (/not (?:currently )?available in your location/i.test(stderr)) return 'Antigravity 暂不支持当前地区。'
  return '暂时无法获取用量，请稍后重试。'
}

export function googleLimits(response: Packet) {
  const limits: Limit[] = []
  for (const group of array(response.command?.data?.groups)) {
    for (const bucket of array(group.buckets)) {
      const remaining = bucket.remaining_fraction
      if (!Number.isFinite(remaining) || remaining < 0 || remaining > 1) continue
      const window = short(bucket.window) + ' ' + short(bucket.name)
      const hours = window.match(/(\d+|five)[ _-]*(?:hours?|h\b)/i)?.[1]
      const period = /week/i.test(window) ? '每周' : /day|daily/i.test(window) ? '每天'
        : hours ? (/five/i.test(hours) ? '5' : hours) + ' 小时' : short(bucket.name)
      limits.push({
        name: [short(group.name).replace(/ Models$/i, ''), period].filter(Boolean).join(' · '),
        left: Math.round(remaining * 100), reset: resetTime(Date.parse(bucket.reset_time)),
      })
    }
  }
  return limits.slice(0, 32)
}

function codexLimits(response: Packet) {
  const limits: Limit[] = []
  const snapshots = Object.values(response.rateLimitsByLimitId ?? {}) as Packet[]
  if (response.rateLimits && !snapshots.some(limit => limit?.limitId === response.rateLimits.limitId))
    snapshots.unshift(response.rateLimits)
  for (const limit of snapshots.slice(0, 16)) {
    for (const window of [limit?.primary, limit?.secondary]) {
      if (!Number.isFinite(window?.usedPercent)) continue
      const mins = window.windowDurationMins
      const label = mins === 10080 ? '每周' : mins === 1440 ? '每天' : mins > 0 ? (mins % 60 ? mins + ' 分钟' : mins / 60 + ' 小时') : ''
      limits.push({
        name: [short(limit.limitName) || short(limit.limitId) || 'Codex', label].filter(Boolean).join(' · ').replace(/^codex\b/i,'Codex'),
        left: Math.max(0, Math.min(100, Math.round(100 - window.usedPercent))), reset: resetTime(window.resetsAt * 1000),
      })
    }
  }
  return limits
}

function creditState(response: Packet) {
  const summary = response.rateLimitResetCredits
  const available = array(summary?.credits).filter(c => c.status === 'available' && c.resetType === 'codexRateLimits' &&
    (!c.expiresAt || c.expiresAt * 1000 > Date.now()) && typeof c.id === 'string' && c.id.length > 0)
  const count = Number(summary?.availableCount)
  const valid = Number.isSafeInteger(count) && count > 0
  return { count: valid ? count : 0, id: available[0]?.id as string | undefined,
    canUse: valid && (summary?.credits == null || available.length > 0), account: response.accountId }
}

export class SessionControls {
  private models: Model[] = []
  private model = ''
  private modes: string[] = []
  private mode = ''
  private modeKey = ''
  private legacyModels = false
  private effort = ''
  private changed = false
  private initialTier = ''
  private serviceTier?: 'default' | 'priority'
  private modelKey = ''
  private effortKey = ''
  private plan = ''
  private credit?: ReturnType<typeof creditState>
  private reading?: ReturnType<typeof execFile>
  private readonly usageController = new AbortController()
  private closed = false
  private resetting = false
  private resetUncertain = false

  constructor(private readonly agent: Agent, private readonly file: string, private readonly root: string,
      private readonly call: Call, private readonly cliEntry?: string) {}

  close() {
    this.closed = true
    this.reading?.kill()
    this.usageController.abort()
  }

  initialize(session: Packet, plan = '') {
    this.plan = short(plan)
    if (this.agent !== 'codex') {
      this.config(session.configOptions)
      if ((this.agent === 'cursor' || this.agent === 'trae') && !this.models.length && session.models?.availableModels) {
        this.legacyModels = true
        this.model = identifier(session.models.currentModelId)
        this.models = array(session.models.availableModels).map(entry => ({
          id:identifier(entry.modelId), label:short(entry.name) || short(entry.modelId), efforts:[],
        })).filter(entry => entry.id)
      }
    } else {
      this.initialTier = short(session.serviceTier)
      this.model = short(session.model)
      this.effort = short(session.reasoningEffort)
    }
  }

  config(options: unknown) {
    const entries = array(options)
    if (this.agent === 'cursor' || this.agent === 'trae') {
      // TRAE's "mode" controls permissions, separate from the conversation's Plan toggle.
      const mode = this.agent === 'trae' ? entries.find(entry => entry.id === 'collaboration_mode')
        : entries.find(entry => entry.category === 'mode' || entry.id === 'mode')
      const supported = this.agent === 'trae' ? ['default','plan'] : ['agent','plan','ask']
      this.modeKey = short(mode?.id)
      this.mode = short(mode?.currentValue)
      this.modes = array(mode?.options).map(entry => short(entry.value)).filter(value => supported.includes(value))
    }
    const model = entries.find(option => option.category === 'model' || option.id === 'model')
    const effort = entries.find(option => [option.category,option.id].some(key => key === 'thought_level' || key === 'reasoning_effort'))
    if (!model) return
    this.modelKey = short(model.id)
    this.legacyModels = false
    this.model = identifier(model.currentValue)
    this.effortKey = short(effort?.id)
    this.effort = short(effort?.currentValue)
    const efforts = array(effort?.options).map(item => short(item.value)).filter(Boolean)
    // Cursor and DeepSeek return parameters for the selected model only.
    const speed = entries.find(option => option.id === 'fast' && option.type === 'select')
    const hasFast = this.agent === 'cursor' && ['true','false'].every(value =>
      array(speed?.options).some(option => option.value === value)) && ['true','false'].includes(speed?.currentValue)
    const groups = array(model.options)
    const distinguish = this.agent === 'deepseek' && groups.filter(group => group.options?.length).length > 1
    this.models = groups.flatMap(item => item.options ? array(item.options).map(entry =>
      distinguish ? { ...entry, name: [short(entry.name), short(item.name)].filter(Boolean).join(' · ') } : entry) : [item])
      .map(item => {
        const id = identifier(item.value)
        return {
          id, label: short(item.name) || short(item.value),
          efforts: this.agent === 'antigravity' || id === this.model ? efforts : [],
          ...(hasFast && id === this.model ? { fast:speed?.currentValue === 'true' } : {}),
        }
      }).filter(item => !!item.id)
  }

  private speed(model: Model) {
    if (model.fast === undefined || model.id !== this.model) return model.fast
    const tier = this.serviceTier ?? this.initialTier
    return tier ? tier === 'priority' : model.fast
  }

  snapshot() {
    const current = this.models.find(entry => entry.id === this.model)
    return { models: this.models, model: this.model, effort: this.effort, plan: this.plan,
      ...(current?.fast !== undefined ? { fast:this.speed(current) } : {}),
      ...(this.modes.length ? { modes:this.modes, mode:this.mode } : {}) }
  }

  async catalog() {
    if (this.agent === 'codex') {
      const result = await this.call('model/list', { limit: 100 }, 12000)
      this.models = array(result.data).filter(m => !m.hidden && short(m.model)).map(m => ({
        id: short(m.model), label: short(m.displayName) || short(m.model), standard: short(m.defaultReasoningEffort),
        images: Array.isArray(m.inputModalities) && m.inputModalities.includes('image'),
        ...(array(m.serviceTiers).some(tier => tier.id === 'priority') ||
          (!m.serviceTiers?.length && Array.isArray(m.additionalSpeedTiers) && m.additionalSpeedTiers.includes('fast')) ? { fast:m.defaultServiceTier === 'priority' } : {}),
        efforts: array(m.supportedReasoningEfforts).map(e => short(e.reasoningEffort)).filter(Boolean),
      }))
      const selected = this.models.find(m => m.id === this.model)
      if (!this.effort) this.effort = selected?.standard || ''
    }
    return this.snapshot()
  }

  async selectMode(sessionId: string, mode: unknown) {
    if (typeof mode !== 'string' || !this.modeKey || !this.modes.includes(mode)) throw Error('当前工作模式不可用。')
    if (mode !== this.mode) {
      const result = await this.call('session/set_config_option', { sessionId, configId:this.modeKey, value:mode }, 12000)
      this.config(result.configOptions)
      if (this.mode !== mode) throw Error('助手未确认工作模式，请重新连接。')
    }
    return this.snapshot()
  }

  async select(sessionId: string, model: unknown, effort: unknown) {
    const entry = this.models.find(item => item.id === model)
    const changeModel = model !== this.model
    if (!entry || (!changeModel && (typeof effort !== 'string' || !entry.efforts.includes(effort))))
      throw Error('当前模型或强度已不可用，请刷新。')
    if (this.legacyModels) {
      await this.call('session/set_model', { sessionId, modelId:entry.id }, 12000)
      this.model = entry.id
    } else if (this.agent !== 'codex') {
      const configId = changeModel ? this.modelKey : this.effortKey
      if (!configId) throw Error('当前服务不支持此选项。')
      const result = await this.call('session/set_config_option', {
        sessionId, configId, value: changeModel ? model : effort,
      }, 12000)
      this.config(result.configOptions)
      if (this.model !== model || (!changeModel && this.effort !== effort)) throw Error('助手未确认该选项，请重新连接。')
    } else {
      if (changeModel && (this.serviceTier || this.initialTier === 'priority')) {
        this.serviceTier = entry.fast ? 'priority' : 'default'
      }
      this.model = entry.id
      this.effort = changeModel ? entry.standard || '' : String(effort)
      this.changed = true
    }
    return this.snapshot()
  }

  acceptsImages() {
    return this.models.some(entry => entry.id === this.model && entry.images)
  }

  async selectSpeed(sessionId: string, model: unknown, fast: unknown) {
    const entry = this.models.find(item => item.id === model)
    if (this.model !== model || entry?.fast === undefined || typeof fast !== 'boolean')
      throw Error('当前模型不支持切换 Fast。')
    if (this.agent === 'cursor') {
      const result = await this.call('session/set_config_option', { sessionId, configId:'fast', value:String(fast) }, 12000)
      this.config(result.configOptions)
      if (this.model !== model || this.snapshot().fast !== fast) throw Error('Cursor 未确认 Fast 设置，请重新连接。')
    } else if (this.agent === 'codex') {
      this.serviceTier = fast ? 'priority' : 'default'
    } else throw Error('当前助手不支持切换 Fast。')
    return this.snapshot()
  }

  async restore(session: string, model: unknown, effort: unknown, mode?: unknown, fast?: unknown) {
    if (mode && this.mode !== mode) {
      if (typeof mode !== 'string' || !this.modes.includes(mode)) return false
      await this.selectMode(session, mode)
    }
    if (!model) return fast === undefined
    const target = this.models.find(item => item.id === model)
    if (!target || (fast !== undefined && typeof fast !== 'boolean')) return false
    if (this.agent !== 'cursor' && fast !== undefined && target.fast === undefined) return false
    if (model !== this.model) await this.select(session, model, undefined)
    if (effort && effort !== this.effort) {
      if (typeof effort !== 'string' || !this.models.find(entry => entry.id === model)?.efforts.includes(effort)) return false
      await this.select(session, model, effort)
    }
    if (typeof fast === 'boolean') {
      const current = this.snapshot().fast
      if (current === undefined) return false
      if (current !== fast) await this.selectSpeed(session, model, fast)
    }
    return true
  }

  overrides() {
    return {
      ...(this.changed ? { model: this.model, effort: this.effort || undefined } : {}),
      ...(this.serviceTier ? { serviceTier:this.serviceTier } : {}),
    }
  }

  async usage() {
    if (this.closed) throw Error('助手连接已关闭。')
    const signal = this.usageController.signal
    if (this.agent === 'cursor') return readCursorUsage(this.file, signal)
    if (this.agent === 'kimi') {
      const limits = await readKimiLimits(this.file, signal)
      return { limits, at:Date.now(), plan:'', count:0, canUse:false }
    }
    if (this.agent === 'deepseek') {
      const balances = await readDeepSeekBalance(this.file, this.cliEntry, this.model, signal)
      return { balances, limits:[], at:Date.now(), plan:'', count:0, canUse:false }
    }
    if (this.agent === 'antigravity') {
      const limits = await new Promise<Limit[]>((resolve, reject) => {
        this.reading = execFile(this.file, ['usage', '--json'], {
          cwd: this.root, windowsHide: true, encoding: 'utf8', timeout: 12000, maxBuffer: 524288,
        }, (error, output, stderr) => {
          this.reading = undefined
          if (error) return reject(Error(antigravityUsageError(stderr, error.killed === true)))
          try { resolve(googleLimits(JSON.parse(output))) }
          catch { reject(Error('无法读取 Antigravity 用量。')) }
        })
      })
      return { limits, at: Date.now(), plan: this.plan, count: 0, canUse: false }
    }
    if (this.agent !== 'codex') throw Error('当前助手未提供账户用量。')
    const result = await this.call('account/rateLimits/read', {}, 12000)
    this.credit = creditState(result)
    const { count, canUse } = this.credit
    return { limits: codexLimits(result), plan: short(result.rateLimits?.planType) || this.plan, at: Date.now(),
      count, canUse: canUse && !this.resetUncertain }
  }

  async reset(confirm: () => Promise<boolean>) {
    const observed = this.credit
    if (this.agent !== 'codex' || !observed?.canUse || this.resetting || this.resetUncertain)
      throw Error('请刷新用量，确认可用重置卡。')
    this.resetting = true
    try {
      if (!await confirm()) return { cancelled: true }
      const fresh = await this.usage()
      if (this.closed || !fresh.canUse || observed.account !== this.credit?.account ||
          observed.id !== this.credit?.id || observed.count !== fresh.count) throw Error('额度已变化，请刷新并重新确认。')
      this.resetUncertain = true
      const result = await this.call('account/rateLimitResetCredit/consume', {
        idempotencyKey: randomUUID(), creditId: observed.id,
      }, 16000).catch(() => { throw Error('无法确认重置结果，请先核对账户用量，不要重复提交。') })
      const messages: Record<string, string> = {
        reset: '已重置用量', nothingToReset: '当前无需重置', noCredit: '没有可用的重置卡', alreadyRedeemed: '该卡已使用',
      }
      if (!Object.hasOwn(messages, result.outcome)) throw Error('请核对账户用量，暂时无法确认重置结果。')
      this.resetUncertain = false
      this.credit = undefined
      return { notice: messages[result.outcome] }
    } finally { this.resetting = false }
  }
}
