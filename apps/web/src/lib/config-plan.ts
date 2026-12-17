import { normalizeUrl } from '@octadash/core'

/**
 * Monitoring as code: a file that says which products, monitors, alert rules
 * and channel settings an organization has, and the plan that brings the
 * organization in line with it. Pure: the server reads the current state and
 * runs the plan's steps through the same tools the panel and MCP use.
 *
 * A field left out of the file is not managed: it keeps whatever it is now.
 * Nothing is deleted unless `prune` asks for it, and even then only monitors
 * and product rules of the products the file names. Products and channels are
 * never deleted from a file, and channel secrets never live in one.
 */

export const CONFIG_VERSION = 1

export const RULE_LEVELS = ['emergency', 'signal', 'off'] as const
export type RuleLevel = (typeof RULE_LEVELS)[number]

export interface RuleConfig {
  level?: RuleLevel
  params?: Record<string, number>
  /** Channel names; empty means every channel, as in the panel. */
  channels?: string[]
}

export interface MonitorConfig {
  name: string
  kind: string
  /** Availability target in percent; null removes it. */
  slo?: number | null
  paused?: boolean
  /** Every other field is a create_monitor argument (url, interval, keyword, cron...). */
  [field: string]: unknown
}

export interface ProductConfig {
  name: string
  slo?: number | null
  monitors?: MonitorConfig[]
  /** The product's own rules, by kind; the others follow the organization. */
  rules?: Record<string, RuleConfig>
}

export interface ChannelConfig {
  name: string
  /** Read only: where it sends (slack, telegram...). Made in the panel, with its secrets. */
  kind?: string
  enabled?: boolean
  language?: 'en' | 'pt-BR'
}

export interface ConfigDoc {
  version: 1
  products?: ProductConfig[]
  /** The organization's rules, by kind. */
  rules?: Record<string, RuleConfig>
  channels?: ChannelConfig[]
}

/** What exists now, as the planner compares it. */
export interface CurrentState {
  products: {
    name: string
    slug: string
    slo: number | null
    monitors: MonitorConfig[]
    /** Every kind, as it applies to the product, and whether the product has its own. */
    rules: Record<string, RuleConfig & { overridden: boolean }>
  }[]
  /** Every kind, as the organization has it. */
  rules: Record<string, RuleConfig>
  channels: ChannelConfig[]
}

export type ChangeAction = 'create' | 'update' | 'delete' | 'reset'
export type ChangeItem = 'product' | 'monitor' | 'rule' | 'channel'

export interface Change {
  action: ChangeAction
  item: ChangeItem
  /** The product it belongs to; absent for the organization's rules and channels. */
  product?: string
  name: string
  /** Field by field, what it is and what it will be. */
  fields?: Record<string, { from: unknown; to: unknown }>
  /** The tool calls that make the change, in order. */
  calls: { tool: string; args: Record<string, unknown> }[]
}

export interface Plan {
  changes: Change[]
  errors: string[]
}

/** Read when a monitor is made, never compared afterwards. */
const CREATE_ONLY = new Set(['provider', 'sip_options', 'source'])
/** Handled on their own, not as create_monitor arguments. */
const OWN_STEPS = new Set(['name', 'kind', 'slo', 'paused'])

const lower = (value: string) => value.trim().toLowerCase()

/** daily_at "03:00" is kept as the cron "0 3 * * *". */
export function dailyCron(value: string): string | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim())
  return match ? `${Number(match[2])} ${Number(match[1])} * * *` : null
}

function sameValue(field: string, want: unknown, have: unknown): boolean {
  if (field === 'url' && typeof want === 'string' && typeof have === 'string') {
    // dns:// and ping:// are not web addresses: compare them as written.
    if (/^https?:\/\//i.test(want) || !/^[a-z]+:\/\//i.test(want)) {
      return (normalizeUrl(want) ?? want) === (normalizeUrl(have) ?? have)
    }
    return want.trim() === have.trim()
  }
  if (field === 'record_type' && typeof want === 'string' && typeof have === 'string') {
    return want.trim().toUpperCase() === have.toUpperCase()
  }
  if (typeof want === 'string' && (have === undefined || have === null)) return want.trim() === ''
  if (typeof want === 'string' && typeof have === 'string') return want.trim() === have.trim()
  if (typeof want === 'boolean' && (have === undefined || have === null)) return want === false
  if (want === null && (have === undefined || have === null)) return true
  // 0 is how a setting such as slow_ms is turned off.
  if (want === 0 && (have === undefined || have === null)) return true
  return JSON.stringify(want) === JSON.stringify(have)
}

function sameChannels(want: string[], have: string[] | undefined): boolean {
  const a = [...new Set(want.map(lower))].sort()
  const b = [...new Set((have ?? []).map(lower))].sort()
  return a.length === b.length && a.every((name, i) => name === b[i])
}

/** The fields of a rule that differ, or null when it already matches. */
function ruleDiff(
  want: RuleConfig,
  have: RuleConfig | undefined,
): Record<string, { from: unknown; to: unknown }> | null {
  const fields: Record<string, { from: unknown; to: unknown }> = {}
  if (want.level !== undefined && want.level !== have?.level) {
    fields.level = { from: have?.level ?? null, to: want.level }
  }
  for (const [key, value] of Object.entries(want.params ?? {})) {
    if (have?.params?.[key] !== value) {
      fields[`params.${key}`] = { from: have?.params?.[key] ?? null, to: value }
    }
  }
  if (want.channels !== undefined && !sameChannels(want.channels, have?.channels)) {
    fields.channels = { from: have?.channels ?? [], to: want.channels }
  }
  return Object.keys(fields).length > 0 ? fields : null
}

function ruleArgs(kind: string, want: RuleConfig, product?: string): Record<string, unknown> {
  return {
    kind,
    ...(product ? { product } : {}),
    ...(want.level !== undefined ? { level: want.level } : {}),
    ...(want.params ? { params: want.params } : {}),
    ...(want.channels !== undefined ? { channels: want.channels } : {}),
  }
}

/** The create_monitor arguments a file gives, without the steps handled apart. */
function monitorFields(monitor: MonitorConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(monitor)) {
    if (!OWN_STEPS.has(key) && value !== undefined) out[key] = value
  }
  return out
}

/** What a heartbeat's schedule is, written either way. */
function scheduleOf(fields: Record<string, unknown>): string | undefined {
  if (typeof fields.daily_at === 'string') return dailyCron(fields.daily_at) ?? fields.daily_at
  if (typeof fields.cron === 'string') return fields.cron.trim()
  return undefined
}

function monitorDiff(
  want: MonitorConfig,
  have: MonitorConfig,
): { fields: Record<string, { from: unknown; to: unknown }>; args: Record<string, unknown> } {
  const fields: Record<string, { from: unknown; to: unknown }> = {}
  const args: Record<string, unknown> = {}
  const given = monitorFields(want)
  const schedule = scheduleOf(given)
  if (schedule !== undefined && schedule !== have.cron) {
    fields.schedule = { from: have.cron ?? null, to: schedule }
    if (typeof given.daily_at === 'string') args.daily_at = given.daily_at
    else args.cron = given.cron
  }
  // A heartbeat on a schedule that the file puts back on an interval.
  if (schedule === undefined && have.cron !== undefined && given.interval !== undefined) {
    fields.schedule = { from: have.cron, to: null }
    args.every_interval = true
  }
  for (const [key, value] of Object.entries(given)) {
    if (CREATE_ONLY.has(key) || key === 'daily_at' || key === 'cron') continue
    if (!sameValue(key, value, have[key])) {
      fields[key] = { from: have[key] ?? null, to: value }
      args[key] = value
    }
  }
  if (want.paused !== undefined && want.paused !== Boolean(have.paused)) {
    fields.paused = { from: Boolean(have.paused), to: want.paused }
    args.paused = want.paused
  }
  return { fields, args }
}

function duplicates(names: string[]): string[] {
  const seen = new Set<string>()
  const twice = new Set<string>()
  for (const name of names.map(lower)) (seen.has(name) ? twice : seen).add(name)
  return [...twice]
}

/**
 * The changes that bring the organization in line with the file. Errors
 * (a channel that does not exist, a monitor whose kind changed, a name used
 * twice) stop the whole plan: nothing is applied while there is one.
 */
export function planConfig(
  desired: ConfigDoc,
  current: CurrentState,
  { prune = false }: { prune?: boolean } = {},
): Plan {
  const changes: Change[] = []
  const errors: string[] = []
  const channelNames = new Set(current.channels.map((c) => lower(c.name)))
  const checkChannels = (where: string, rule: RuleConfig) => {
    for (const name of rule.channels ?? []) {
      if (!channelNames.has(lower(name))) {
        errors.push(
          `${where}: no channel "${name}". Make it in the panel (Octadash settings > Alert channels); its secrets stay out of the file.`,
        )
      }
    }
  }

  // Channels: settings only. They are made in the panel, with their secrets.
  for (const name of duplicates((desired.channels ?? []).map((c) => c.name))) {
    errors.push(`Channel "${name}" is in the file twice.`)
  }
  for (const want of desired.channels ?? []) {
    const have = current.channels.find((c) => lower(c.name) === lower(want.name))
    if (!have) {
      errors.push(
        `No channel "${want.name}". Make it in the panel (Octadash settings > Alert channels); its secrets stay out of the file.`,
      )
      continue
    }
    if (want.kind !== undefined && have.kind !== undefined && lower(want.kind) !== have.kind) {
      errors.push(`Channel "${want.name}" is ${have.kind}, not ${want.kind}.`)
      continue
    }
    const fields: Record<string, { from: unknown; to: unknown }> = {}
    const args: Record<string, unknown> = { channel: have.name }
    if (want.enabled !== undefined && want.enabled !== have.enabled) {
      fields.enabled = { from: have.enabled ?? null, to: want.enabled }
      args.enabled = want.enabled
    }
    if (want.language !== undefined && want.language !== have.language) {
      fields.language = { from: have.language ?? null, to: want.language }
      args.language = want.language
    }
    if (Object.keys(fields).length > 0) {
      changes.push({
        action: 'update',
        item: 'channel',
        name: have.name,
        fields,
        calls: [{ tool: 'update_channel', args }],
      })
    }
  }

  // The organization's rules.
  for (const [kind, want] of Object.entries(desired.rules ?? {})) {
    checkChannels(`Rule ${kind}`, want)
    const fields = ruleDiff(want, current.rules[kind])
    if (fields) {
      changes.push({
        action: 'update',
        item: 'rule',
        name: kind,
        fields,
        calls: [{ tool: 'set_alert_rule', args: ruleArgs(kind, want) }],
      })
    }
  }

  // Products, their monitors and their own rules.
  for (const name of duplicates((desired.products ?? []).map((p) => p.name))) {
    errors.push(`Product "${name}" is in the file twice.`)
  }
  for (const wantProduct of desired.products ?? []) {
    const have = current.products.find(
      (p) => lower(p.name) === lower(wantProduct.name) || p.slug === lower(wantProduct.name),
    )
    const product = have?.name ?? wantProduct.name
    if (!have) {
      changes.push({
        action: 'create',
        item: 'product',
        name: product,
        calls: [{ tool: 'create_product', args: { name: product } }],
      })
    }
    if (wantProduct.slo !== undefined && wantProduct.slo !== (have?.slo ?? null)) {
      changes.push({
        action: have ? 'update' : 'create',
        item: 'product',
        name: product,
        fields: { slo: { from: have?.slo ?? null, to: wantProduct.slo } },
        calls: [{ tool: 'set_slo', args: { product, target: wantProduct.slo } }],
      })
    }

    const monitors = wantProduct.monitors ?? []
    for (const name of duplicates(monitors.map((m) => m.name))) {
      errors.push(`${product}: monitor "${name}" is in the file twice.`)
    }
    for (const want of monitors) {
      const current = have?.monitors.find((m) => lower(m.name) === lower(want.name))
      if (!current) {
        const calls: Change['calls'] = [
          {
            tool: 'create_monitor',
            args: { product, ...monitorFields(want), name: want.name, kind: want.kind },
          },
        ]
        if (want.paused) {
          calls.push({
            tool: 'update_monitor',
            args: { product, monitor: want.name, paused: true },
          })
        }
        if (want.slo !== undefined && want.slo !== null) {
          calls.push({ tool: 'set_slo', args: { product, monitor: want.name, target: want.slo } })
        }
        changes.push({ action: 'create', item: 'monitor', product, name: want.name, calls })
        continue
      }
      if (lower(String(want.kind)) !== current.kind) {
        errors.push(
          `${product}: monitor "${current.name}" is ${current.kind}, not ${want.kind}. A monitor keeps its kind: give the new one another name, and delete the old one in the panel or with prune.`,
        )
        continue
      }
      const { fields, args } = monitorDiff(want, current)
      const calls: Change['calls'] = []
      if (Object.keys(args).length > 0) {
        calls.push({ tool: 'update_monitor', args: { product, monitor: current.name, ...args } })
      }
      if (want.slo !== undefined && want.slo !== (current.slo ?? null)) {
        fields.slo = { from: current.slo ?? null, to: want.slo }
        calls.push({ tool: 'set_slo', args: { product, monitor: current.name, target: want.slo } })
      }
      if (calls.length > 0) {
        changes.push({
          action: 'update',
          item: 'monitor',
          product,
          name: current.name,
          fields,
          calls,
        })
      }
    }
    if (prune && have && wantProduct.monitors !== undefined) {
      for (const old of have.monitors) {
        if (monitors.some((m) => lower(m.name) === lower(old.name))) continue
        changes.push({
          action: 'delete',
          item: 'monitor',
          product,
          name: old.name,
          calls: [{ tool: 'delete_monitor', args: { product, monitor: old.name } }],
        })
      }
    }

    for (const [kind, want] of Object.entries(wantProduct.rules ?? {})) {
      checkChannels(`${product}: rule ${kind}`, want)
      const haveRule = have?.rules[kind] ?? current.rules[kind]
      const fields = ruleDiff(want, haveRule)
      if (fields) {
        changes.push({
          action: 'update',
          item: 'rule',
          product,
          name: kind,
          fields,
          calls: [{ tool: 'set_alert_rule', args: ruleArgs(kind, want, product) }],
        })
      }
    }
    if (prune && have && wantProduct.rules !== undefined) {
      for (const [kind, rule] of Object.entries(have.rules)) {
        if (!rule.overridden || kind in wantProduct.rules) continue
        changes.push({
          action: 'reset',
          item: 'rule',
          product,
          name: kind,
          calls: [{ tool: 'set_alert_rule', args: { kind, product, reset: true } }],
        })
      }
    }
  }

  return { changes, errors }
}

/** "update monitor Site (Pagebird): interval 60 → 30": one line per change, for people. */
export function describeChange(change: Change): string {
  const where = change.product ? ` (${change.product})` : ''
  const sign = { create: '+', update: '~', delete: '-', reset: '↺' }[change.action]
  const fields = Object.entries(change.fields ?? {})
    .map(([field, { from, to }]) => `${field} ${show(from)} → ${show(to)}`)
    .join(', ')
  return `${sign} ${change.action} ${change.item} ${change.name}${where}${fields ? `: ${fields}` : ''}`
}

function show(value: unknown): string {
  if (value === null || value === undefined) return 'none'
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'every channel'
  if (typeof value === 'string') return JSON.stringify(value)
  return String(value)
}
