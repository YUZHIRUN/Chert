import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Agent } from './agentProtocol.cjs'

type Packet = Record<string, any>
type Call = (method: string, params: object, timeout: number) => Promise<Packet>
type Model = { id: string; label: string; efforts: string[]; standard?: string; images?: boolean }
type Limit = { name: string; left: number; reset?: number }
const short = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 128) : ''
const array = (items: unknown): Packet[] => Array.isArray(items) ? items.filter(item => item && typeof item === 'object').slice(0, 200) : []
const resetTime = (value: number) => Number.isFinite(value) && value > 0 && value < 8e15 ? value : undefined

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
  private effort = ''
  private changed = false
  private modelKey = ''
  private effortKey = ''
  private plan = ''
  private credit?: ReturnType<typeof creditState>
  private reading?: ReturnType<typeof execFile>
  private closed = false
  private resetting = false
  private resetUncertain = false

  constructor(private readonly agent: Agent, private readonly file: string, private readonly root: string, private readonly call: Call) {}

  close() {
    this.closed = true
    this.reading?.kill()
  }

  initialize(session: Packet, plan = '') {
    this.plan = short(plan)
    if (this.agent === 'antigravity') this.config(session.configOptions)
    else {
      this.model = short(session.model)
      this.effort = short(session.reasoningEffort)
    }
  }

  config(options: unknown) {
    const entries = array(options)
    const model = entries.find(option => option.category === 'model' || option.id === 'model')
    const effort = entries.find(option => ['thought_level','reasoning_effort'].includes(option.category ?? option.id))
    if (!model) return
    this.modelKey = short(model.id)
    this.model = short(model.currentValue)
    this.effortKey = short(effort?.id)
    this.effort = short(effort?.currentValue)
    const efforts = array(effort?.options).map(item => short(item.value)).filter(Boolean)
    this.models = array(model.options).flatMap(item => item.options ? array(item.options) : [item])
      .map(item => ({ id: short(item.value), label: short(item.name) || short(item.value), efforts }))
      .filter(item => !!item.id)
  }

  snapshot() {
    return { models: this.models, model: this.model, effort: this.effort, plan: this.plan }
  }

  async catalog() {
    if (this.agent === 'codex') {
      const result = await this.call('model/list', { limit: 100 }, 12000)
      this.models = array(result.data).filter(m => !m.hidden && short(m.model)).map(m => ({
        id: short(m.model), label: short(m.displayName) || short(m.model), standard: short(m.defaultReasoningEffort),
        images: Array.isArray(m.inputModalities) && m.inputModalities.includes('image'),
        efforts: array(m.supportedReasoningEfforts).map(e => short(e.reasoningEffort)).filter(Boolean),
      }))
      const selected = this.models.find(m => m.id === this.model)
      if (!this.effort) this.effort = selected?.standard || ''
    }
    return this.snapshot()
  }

  async select(sessionId: string, model: unknown, effort: unknown) {
    const entry = this.models.find(item => item.id === model)
    const changeModel = model !== this.model
    if (!entry || (!changeModel && (typeof effort !== 'string' || !entry.efforts.includes(effort))))
      throw Error('当前模型或强度已不可用，请刷新。')
    if (this.agent === 'antigravity') {
      const configId = changeModel ? this.modelKey : this.effortKey
      if (!configId) throw Error('当前服务不支持此选项。')
      const result = await this.call('session/set_config_option', {
        sessionId, configId, value: changeModel ? model : effort,
      }, 12000)
      this.config(result.configOptions)
      if (this.model !== model || (!changeModel && this.effort !== effort)) throw Error('助手未确认该选项，请重新连接。')
    } else {
      this.model = entry.id
      this.effort = changeModel ? entry.standard || '' : String(effort)
      this.changed = true
    }
    return this.snapshot()
  }

  acceptsImages() {
    return this.models.some(entry => entry.id === this.model && entry.images)
  }

  async restore(session: string, model: unknown, effort: unknown) {
    if (!model) return true
    if (!this.models.some(entry => entry.id === model)) return false
    if (model !== this.model) await this.select(session, model, undefined)
    if (effort && effort !== this.effort) {
      if (typeof effort !== 'string' || !this.models.find(entry => entry.id === model)?.efforts.includes(effort)) return false
      await this.select(session, model, effort)
    }
    return true
  }

  overrides() {
    return this.changed ? { model: this.model, effort: this.effort || undefined } : {}
  }

  async usage() {
    if (this.agent === 'antigravity') {
      const limits = await new Promise<Limit[]>((resolve, reject) => {
        this.reading = execFile(this.file, ['usage', '--json'], {
          cwd: this.root, windowsHide: true, encoding: 'utf8', timeout: 12000, maxBuffer: 524288,
        }, (error, output) => {
          this.reading = undefined
          if (error) return reject(Error('无法获取用量，请检查 CLI 版本和登录方式。'))
          try { resolve(googleLimits(JSON.parse(output))) }
          catch { reject(Error('无法读取 Antigravity 用量。')) }
        })
      })
      return { limits, at: Date.now(), plan: this.plan, count: 0, canUse: false }
    }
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
