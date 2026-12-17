import {
  allows,
  INCIDENT_KINDS,
  type IncidentKind,
  listChannels,
  listOrgMonitors,
  listProjects,
  listRules,
  listSources,
  RULE_DEFAULTS,
} from '@octadash/db'
import { parseDnsTarget, parsePingTarget, parsePortTarget } from '@octadash/uptime'
import { z } from 'zod'
import {
  type ConfigDoc,
  type CurrentState,
  describeChange,
  type MonitorConfig,
  type Plan,
  planConfig,
  RULE_LEVELS,
  type RuleConfig,
} from '@/lib/config-plan'
import { services } from './context'
import type { McpContext, Tool } from './mcp-shared'

/**
 * Monitoring as code: export_config writes what exists as a file,
 * plan_config says what a file would change, apply_config makes those
 * changes through the same tools the panel and MCP use (so each one leaves
 * its own line in the audit log). The CLI `octadash` (npm) calls these over
 * the REST API.
 */

const ruleSchema = z.strictObject({
  level: z.enum(RULE_LEVELS).optional(),
  params: z.record(z.string(), z.number()).optional(),
  channels: z.array(z.string().trim().min(1)).max(50).optional(),
})
const rulesSchema = z.partialRecord(
  z.enum(INCIDENT_KINDS as [IncidentKind, ...IncidentKind[]]),
  ruleSchema,
)
const slo = z.number().gt(0).lt(100).nullable().optional()
const monitorSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.string().trim().min(1),
    slo,
    paused: z.boolean().optional(),
  })
  .catchall(z.unknown())
const productSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  slo,
  monitors: z.array(monitorSchema).max(500).optional(),
  rules: rulesSchema.optional(),
})
const channelSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  kind: z.string().optional(),
  enabled: z.boolean().optional(),
  language: z.enum(['en', 'pt-BR']).optional(),
})
export const configSchema = z.strictObject({
  version: z.literal(1),
  products: z.array(productSchema).max(500).optional(),
  rules: rulesSchema.optional(),
  channels: z.array(channelSchema).max(200).optional(),
})

const configInput = z
  .record(z.string(), z.unknown())
  .describe(
    'The configuration, as export_config gives it: { version: 1, products: [{ name, slo?, monitors?: [{ name, kind, ...create_monitor arguments, slo?, paused? }], rules?: { <kind>: { level?, params?, channels? } } }], rules?: { <kind>: {...} }, channels?: [{ name, enabled?, language? }] }. A field left out keeps its current value.',
  )
const pruneInput = z
  .boolean()
  .optional()
  .describe(
    'Also delete the monitors, and reset the product rules, of the products in the file that the file does not list. Products and channels are never deleted.',
  )

/** "monitor_down" params a kind does not take, as errors. */
function paramErrors(where: string, rules: Record<string, RuleConfig> | undefined): string[] {
  const errors: string[] = []
  for (const [kind, rule] of Object.entries(rules ?? {})) {
    const known = RULE_DEFAULTS[kind as IncidentKind]?.params ?? {}
    const unknown = Object.keys(rule.params ?? {}).filter((key) => !(key in known))
    if (unknown.length) {
      const takes = Object.keys(known)
      errors.push(
        `${where}rule ${kind} has no ${unknown.join(', ')}${takes.length ? ` (it takes ${takes.join(', ')})` : ' (it takes no numbers)'}.`,
      )
    }
  }
  return errors
}

/** "Pagebird: monitor "Site" interval: " for products.0.monitors.1.interval: names, not numbers. */
function where(raw: unknown, path: PropertyKey[]): string {
  const out: string[] = []
  let node: unknown = raw
  for (let i = 0; i < path.length; i++) {
    const key = path[i]
    const next = (node as Record<PropertyKey, unknown> | undefined)?.[key as string]
    const name = (next as { name?: unknown } | undefined)?.name
    if (typeof key === 'number' && typeof name === 'string') {
      const parent = path[i - 1]
      out.push(
        parent === 'monitors'
          ? `monitor "${name}"`
          : parent === 'channels'
            ? `channel "${name}"`
            : `${name}:`,
      )
    } else if (key !== 'products' && key !== 'monitors' && key !== 'channels') {
      out.push(String(key))
    }
    node = next
  }
  return out.length ? `${out.join(' ').replace(/:$/, '')}: ` : ''
}

/** The file, checked: its shape, each rule's numbers and each monitor's fields. */
async function readConfig(raw: unknown): Promise<{ doc: ConfigDoc | null; errors: string[] }> {
  const parsed = configSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      doc: null,
      errors: parsed.error.issues.map((i) => `${where(raw, i.path)}${i.message}`),
    }
  }
  const doc = parsed.data as ConfigDoc
  const errors = paramErrors('', doc.rules)
  const { MCP_TOOLS } = await import('./mcp-tools')
  const create = MCP_TOOLS.find((t) => t.name === 'create_monitor')
  for (const product of doc.products ?? []) {
    errors.push(...paramErrors(`${product.name}: `, product.rules))
    for (const monitor of product.monitors ?? []) {
      const { slo: _slo, paused: _paused, ...fields } = monitor
      const checked = create?.input.strict().safeParse({ product: product.name, ...fields })
      if (checked && !checked.success) {
        for (const issue of checked.error.issues) {
          const field = issue.path.join('.')
          const keys = 'keys' in issue ? ` ${(issue.keys as string[]).join(', ')}` : ''
          errors.push(
            `${product.name}: monitor "${monitor.name}"${field ? ` ${field}` : ''}: ${issue.message}${issue.code === 'unrecognized_keys' ? '' : keys}`,
          )
        }
      }
    }
  }
  return { doc, errors }
}

/** A monitor as a file writes it: the create_monitor arguments that make it again. */
function monitorConfig(
  m: Awaited<ReturnType<typeof listOrgMonitors>>[number],
  sourceNames: Map<string, string>,
): MonitorConfig {
  const out: MonitorConfig = { name: m.name, kind: m.kind }
  const port = m.kind === 'tcp' || m.kind === 'udp'
  const heartbeat = m.kind === 'heartbeat'
  if (port) {
    const target = parsePortTarget(m.url)
    if (target) {
      out.host = target.host
      out.port = target.port
    }
  } else if (m.kind === 'dns') {
    const target = parseDnsTarget(m.url)
    if (target) {
      out.host = target.host
      out.record_type = target.type
    }
  } else if (m.kind === 'ping') {
    const host = parsePingTarget(m.url)
    if (host) out.host = host
  } else if (!heartbeat && m.url) {
    out.url = m.url
  }
  if (m.payload) out.payload = m.payload
  if (m.keyword) out.keyword = m.keyword
  if (m.keyword_absent) out.keyword_absent = true
  if (heartbeat && m.schedule) out.cron = m.schedule
  else out.interval = m.interval_seconds
  if (heartbeat) out.grace = m.grace_seconds
  else out.timeout = m.timeout_seconds
  if (m.slow_ms !== null) out.slow_ms = m.slow_ms
  if (m.runbook) out.runbook = m.runbook
  if (m.source_id && sourceNames.has(m.source_id)) out.source = sourceNames.get(m.source_id)
  if (m.slo_target !== null) out.slo = m.slo_target
  if (m.paused) out.paused = true
  return out
}

/** Everything a file can say, as it is now. */
async function currentState(orgId: string): Promise<CurrentState> {
  const { db } = services()
  const [projects, monitors, channels] = await Promise.all([
    listProjects(db, orgId),
    listOrgMonitors(db, orgId),
    listChannels(db, orgId),
  ])
  const channelName = new Map(channels.map((c) => [c.id, c.name]))
  const names = (ids: string[] | null) =>
    (ids ?? []).map((id) => channelName.get(id)).filter((n): n is string => Boolean(n))
  const asRules = (rules: Awaited<ReturnType<typeof listRules>>) =>
    Object.fromEntries(
      rules.map((r) => [
        r.kind,
        {
          level: r.level,
          params: r.params,
          channels: names(r.channelIds),
          overridden: r.overridden,
        },
      ]),
    )
  const products = await Promise.all(
    projects.map(async (p) => {
      const [rules, sources] = await Promise.all([
        listRules(db, orgId, p.id),
        listSources(db, orgId, p.id),
      ])
      const sourceNames = new Map(sources.map((s) => [s.id, s.name]))
      return {
        name: p.name,
        slug: p.slug,
        slo: p.slo_target,
        monitors: monitors
          .filter((m) => m.project_id === p.id)
          .map((m) => monitorConfig(m, sourceNames)),
        rules: asRules(rules),
      }
    }),
  )
  return {
    products,
    rules: asRules(await listRules(db, orgId, null)),
    channels: channels.map((c) => ({
      name: c.name,
      kind: c.integration,
      enabled: c.enabled,
      language: c.locale === 'pt-BR' ? 'pt-BR' : 'en',
    })),
  }
}

const sameParams = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys(b).every((key) => a[key] === b[key])

/** The state as a file: only what differs from the defaults, so it reads short. */
export function stateToConfig(state: CurrentState, only?: string): ConfigDoc {
  const strip = ({ overridden: _o, ...rule }: RuleConfig & { overridden?: boolean }) => {
    const out: RuleConfig = { level: rule.level, params: rule.params }
    if (rule.channels?.length) out.channels = rule.channels
    if (!out.params || Object.keys(out.params).length === 0) delete out.params
    return out
  }
  const orgRules: Record<string, RuleConfig> = {}
  for (const [kind, rule] of Object.entries(state.rules)) {
    const defaults = RULE_DEFAULTS[kind as IncidentKind]
    if (
      defaults &&
      rule.level === defaults.level &&
      sameParams(rule.params ?? {}, defaults.params as Record<string, number>) &&
      !rule.channels?.length
    )
      continue
    orgRules[kind] = strip(rule)
  }
  const wanted = only?.trim().toLowerCase()
  const products = state.products
    .filter((p) => !wanted || p.slug === wanted || p.name.toLowerCase() === wanted)
    .map((p) => {
      const own = Object.entries(p.rules).filter(([, rule]) => rule.overridden)
      return {
        name: p.name,
        ...(p.slo !== null ? { slo: p.slo } : {}),
        monitors: p.monitors,
        ...(own.length ? { rules: Object.fromEntries(own.map(([k, r]) => [k, strip(r)])) } : {}),
      }
    })
  return {
    version: 1,
    products,
    ...(Object.keys(orgRules).length ? { rules: orgRules } : {}),
    channels: state.channels,
  }
}

/** The plan for a file, with the calls this token may not make as errors. */
async function planFor(
  raw: unknown,
  ctx: McpContext,
  prune: boolean,
): Promise<Plan & { doc: ConfigDoc | null; refused: string[] }> {
  const { doc, errors } = await readConfig(raw)
  if (!doc) return { doc, changes: [], errors, refused: [] }
  const plan = planConfig(doc, await currentState(ctx.orgId), { prune })
  const { MCP_TOOLS } = await import('./mcp-tools')
  const refused = new Set<string>()
  for (const change of plan.changes) {
    for (const call of change.calls) {
      const tool = MCP_TOOLS.find((t) => t.name === call.tool)
      if (!tool) refused.add(`${call.tool} does not exist on this server.`)
      else if (!tool.needs.every(([resource, need]) => allows(ctx.scopes, resource, need))) {
        refused.add(
          `This token cannot ${call.tool} (it needs ${tool.needs.map(([r, n]) => `${n} ${r}`).join(' and ')}).`,
        )
      }
    }
  }
  return { doc, changes: plan.changes, errors: [...errors, ...plan.errors], refused: [...refused] }
}

const shown = (plan: Plan & { refused: string[] }) => ({
  changes: plan.changes.map((c) => ({ summary: describeChange(c), ...c })),
  errors: plan.errors,
  /** Changes this token may not make: a plan in CI with a read-only token still works. */
  refused: plan.refused,
})

export const CONFIG_TOOLS: Tool[] = [
  {
    name: 'export_config',
    needs: [
      ['products', 'read'],
      ['monitors', 'read'],
      ['alerts', 'read'],
    ],
    title: 'Configuration as a file',
    description:
      'The products, their monitors (with the create_monitor arguments that make each again), alert rules that differ from the defaults (the organization\'s and each product\'s own) and the channels (name, kind, on or off, language; never their secrets), as the document plan_config and apply_config take. Keep it in a repository as octadash.yml: the CLI "npx octadash pull" writes it.',
    input: z.object({
      product: z.string().optional().describe('Product slug or name; leave out for every product.'),
    }),
    async run(input, { orgId }) {
      const state = await currentState(orgId)
      const product = input.product as string | undefined
      if (product) {
        const wanted = product.trim().toLowerCase()
        if (!state.products.some((p) => p.slug === wanted || p.name.toLowerCase() === wanted)) {
          throw new Error(
            `No product "${product}". Products: ${state.products.map((p) => p.slug).join(', ') || 'none yet'}.`,
          )
        }
      }
      return stateToConfig(state, product)
    },
  },
  {
    name: 'plan_config',
    needs: [
      ['products', 'read'],
      ['monitors', 'read'],
      ['alerts', 'read'],
    ],
    title: 'What a configuration file would change',
    description:
      'Compares a configuration (as export_config gives it) with what exists and lists each change apply_config would make: create, update (field by field, from and to), delete and reset (only with prune). Changes nothing. errors lists what stops the file from being applied: a channel that does not exist (channels are made in the panel, with their secrets), a monitor whose kind changed, a name used twice, a field a monitor does not take. refused lists the changes this token may not make (a read-only token can plan, not apply).',
    input: z.object({ config: configInput, prune: pruneInput }),
    async run(input, ctx) {
      return shown(await planFor(input.config, ctx, Boolean(input.prune)))
    },
  },
  {
    name: 'apply_config',
    needs: [
      ['products', 'read'],
      ['monitors', 'read'],
      ['alerts', 'read'],
      ['monitors', 'write'],
    ],
    title: 'Apply a configuration file',
    description:
      'Makes the changes plan_config lists, in order, through the same tools (create_product, create_monitor, update_monitor, set_slo, set_alert_rule, update_channel, and delete_monitor with prune), each leaving its line in the audit log. Nothing is applied while plan_config has errors. A field left out keeps its current value. Stops at the first change that fails and says which changes were made. Show the person the plan first: with prune it deletes monitors, which cannot be undone.',
    input: z.object({ config: configInput, prune: pruneInput }),
    writes: true,
    async run(input, ctx) {
      const plan = await planFor(input.config, ctx, Boolean(input.prune))
      if (plan.errors.length > 0 || plan.refused.length > 0)
        return { applied: false, ...shown(plan) }
      const { MCP_TOOLS } = await import('./mcp-tools')
      const done: string[] = []
      for (const change of plan.changes) {
        try {
          for (const call of change.calls) {
            const tool = MCP_TOOLS.find((t) => t.name === call.tool)
            if (!tool) throw new Error(`${call.tool} does not exist on this server.`)
            const args = tool.input.parse(call.args) as Record<string, unknown>
            await tool.run(args, ctx)
          }
          done.push(describeChange(change))
        } catch (err) {
          return {
            applied: done.length > 0 ? 'partly' : false,
            done,
            failed: {
              summary: describeChange(change),
              error: err instanceof Error ? err.message : String(err),
            },
            left: plan.changes.slice(done.length + 1).map(describeChange),
          }
        }
      }
      return { applied: true, done }
    },
  },
]
