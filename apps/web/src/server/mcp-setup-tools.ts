import { normalizeUrl } from '@octadash/core'
import {
  AREAS,
  addSourceArea,
  cleanRunbook,
  createGroup,
  createMonitor,
  deleteGroup,
  deleteMonitor,
  deleteProject,
  deleteSource,
  getMonitor,
  getOrganizationSettings,
  isSloTarget,
  isSlowMs,
  listGroups,
  listOrgMonitors,
  listProjects,
  listSourceKeys,
  MASK_KINDS,
  MAX_DROP_RULES,
  MAX_MASK_RULES,
  MAX_RATE_LIMIT,
  type MonitorKind,
  RULE_KINDS,
  RULE_OPS,
  renameSource,
  rotateSourceKey,
  SOURCE_AREAS,
  setMonitorSlo,
  setMonitorUsers,
  setProductSlo,
  setProjectArea,
  setSourceRateLimit,
  setSourceRules,
  setSourceVisitorMode,
  slowKind,
  stopOldKey,
  updateGroup,
  updateMonitor,
  updateProject,
} from '@octadash/db'
import {
  checkDns,
  checkPing,
  checkPort,
  checkUrl,
  DNS_TYPES,
  describeTarget,
  dnsTarget,
  isValidSchedule,
  parseDnsTarget,
  parsePortTarget,
  partLabel,
  pingTarget,
  portTarget,
  readStatusParts,
  STATUS_PROVIDERS,
  sipOptions,
} from '@octadash/uptime'
import { z } from 'zod'
import { ROTATE_OVERLAPS, SOURCE_PLATFORMS } from '@/lib/sources'
import { BROWSER_ADDRESS_ERRORS, saveBrowserAddress } from './browser-address'
import { services } from './context'
import { oneProduct, oneProductInput, oneSource, panelUrl, type Tool } from './mcp-shared'

/**
 * The tools that change how a product is set up, the same changes the panel
 * makes: products and groups, sources and their keys, areas and monitors.
 * Each needs write on its item; deleting needs the delete permission too.
 */

const sourceInput = z.string().describe('Source id or name, from list_sources or create_source.')
const monitorInput = z
  .string()
  .describe('Monitor id or name, from uptime_status or create_monitor.')

async function oneGroup(orgId: string, chosen: string) {
  const groups = await listGroups(services().db, orgId)
  const wanted = chosen.trim().toLowerCase()
  const found = groups.find(
    (g) => g.id === wanted || g.slug === wanted || g.name.toLowerCase() === wanted,
  )
  if (!found)
    throw new Error(
      `No group "${chosen}". Groups: ${groups.map((g) => g.slug).join(', ') || 'none yet'}.`,
    )
  return found
}

async function productIds(orgId: string, names: string[]) {
  const ids: string[] = []
  for (const name of names) ids.push((await oneProduct(orgId, name)).id)
  return [...new Set(ids)]
}

/** A monitor by id, or by name within a product (or the organization when unique). */
async function oneMonitor(orgId: string, chosen: string, productName?: string) {
  const { db } = services()
  const byId = /^[0-9a-f-]{36}$/i.test(chosen) ? await getMonitor(db, orgId, chosen) : undefined
  if (byId) return byId
  const all = await listOrgMonitors(db, orgId)
  const project = productName ? await oneProduct(orgId, productName) : null
  const wanted = chosen.trim().toLowerCase()
  const found = all.filter(
    (m) =>
      (!project || m.project_id === project.id) &&
      (m.name.toLowerCase() === wanted || m.url?.toLowerCase() === wanted),
  )
  if (found.length === 1 && found[0]) return found[0]
  if (found.length > 1) throw new Error(`"${chosen}" matches several monitors: name the product.`)
  throw new Error(`No monitor "${chosen}". Call uptime_status for the list.`)
}

function checkedUrl(value: string | undefined) {
  const url = normalizeUrl(value ?? '')
  if (!url || !/^https?:\/\//.test(url)) throw new Error('Give a full http or https address.')
  return url
}

function checkedPing(host: string | undefined) {
  const target = pingTarget(host ?? '')
  if (!target) throw new Error('Give a host name or an IP address.')
  return target
}

function checkedDns(host: string | undefined, type: string | undefined) {
  const target = dnsTarget(host ?? '', type ?? 'A')
  if (!target) throw new Error('Give a domain name (not an IP address) and a record type.')
  return target
}

function checkedTarget(kind: 'tcp' | 'udp', host: string | undefined, port: number | undefined) {
  const target = portTarget(kind, host ?? '', port ?? 0)
  if (!target) throw new Error('Give a host name or IP address and a port from 1 to 65535.')
  return target
}

/**
 * The payload and keyword given, as the monitor keeps them: undefined keeps
 * the current one, "" removes it. sip_options fills a SIP OPTIONS for the
 * target and, without a keyword, expects "SIP/2.0" back.
 */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function answerChecks(
  kind: string,
  url: string | null,
  input: Record<string, unknown>,
): { payload?: string | null; keyword?: string | null; keywordAbsent?: boolean } {
  const port = kind === 'tcp' || kind === 'udp'
  const out: { payload?: string | null; keyword?: string | null; keywordAbsent?: boolean } = {}
  if (input.sip_options) {
    const target = parsePortTarget(url)
    if (kind !== 'udp' || !target) throw new Error('sip_options is for UDP monitors.')
    out.payload = sipOptions(target.host, target.port)
    if (input.keyword === undefined) out.keyword = 'SIP/2.0'
  } else if (input.payload !== undefined) {
    if (!port && input.payload) throw new Error('payload is for TCP and UDP monitors.')
    out.payload = String(input.payload) || null
  }
  if (input.keyword !== undefined) {
    if (kind === 'heartbeat' || kind === 'ping') throw new Error(`A ${kind} has no answer to read.`)
    if (kind === 'status') throw new Error('A status page is read whole: no keyword.')
    out.keyword = String(input.keyword).trim() || null
  }
  if (input.keyword_absent !== undefined) {
    if ((port || kind === 'dns' || kind === 'ping') && input.keyword_absent)
      throw new Error('keyword_absent is for sites and /health.')
    out.keywordAbsent = Boolean(input.keyword_absent)
  }
  return out
}

/** A heartbeat's expectation: every N seconds, once a day at a time, or a cron schedule. */
async function scheduleOf(
  orgId: string,
  input: { daily_at?: string; cron?: string },
): Promise<string | null> {
  if (input.daily_at) {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(input.daily_at)
    if (!match) throw new Error('daily_at is HH:MM, such as 03:00.')
    return `${Number(match[2])} ${Number(match[1])} * * *`
  }
  if (input.cron) {
    const settings = await getOrganizationSettings(services().db, orgId)
    if (!isValidSchedule(input.cron, settings.timeZone))
      throw new Error('That cron schedule is not valid.')
    return input.cron.trim().replace(/\s+/g, ' ')
  }
  return null
}

const monitorView = (m: NonNullable<Awaited<ReturnType<typeof getMonitor>>>) => {
  const ingest = services().env.OCTADASH_INGEST_URL.replace(/\/+$/, '')
  return {
    id: m.id,
    name: m.name,
    kind: m.kind,
    url: m.url,
    intervalSeconds: m.interval_seconds,
    timeoutSeconds: m.timeout_seconds,
    graceSeconds: m.grace_seconds,
    schedule: m.schedule,
    ...(m.payload ? { payload: m.payload } : {}),
    ...(m.keyword ? { keyword: m.keyword, keywordAbsent: m.keyword_absent } : {}),
    ...(m.kind === 'status' ? { parts: m.status_parts } : {}),
    paused: m.paused,
    ...(m.runbook ? { runbook: m.runbook } : {}),
    ...(m.slow_ms ? { slowMs: m.slow_ms } : {}),
    ...(m.kind === 'dns' ? { dnsAnswer: m.dns_answer } : {}),
    ...(m.heartbeat_token ? { heartbeatUrl: `${ingest}/o/v1/hb/${m.heartbeat_token}` } : {}),
  }
}

const interval = z
  .number()
  .int()
  .min(30)
  .max(86_400)
  .optional()
  .describe(
    'Seconds between checks (sites, /health) or the most between beats (heartbeats). 60 by default.',
  )
const host = z
  .string()
  .max(260)
  .optional()
  .describe(
    'TCP, UDP and ping: the host name or IP address, such as voice.example.com. DNS: the name to look up, such as pagebird.com.',
  )
const recordType = z
  .enum(DNS_TYPES)
  .optional()
  .describe('DNS: the record asked for (A, AAAA, CNAME, MX, NS or TXT). A by default.')
const port = z.number().int().min(1).max(65_535).optional().describe('TCP and UDP: the port.')
const payload = z
  .string()
  .max(2000)
  .optional()
  .describe(
    'TCP: sent once connected (PING for Redis). UDP: the message the service answers. Line breaks go out as CRLF. "" removes it.',
  )
const sipOptionsInput = z
  .boolean()
  .optional()
  .describe('UDP: send a SIP OPTIONS to the host and port; any SIP answer means up.')
const keyword = z
  .string()
  .max(200)
  .optional()
  .describe(
    'Text the answer must contain (the first 64 KB of a page). DNS: a record must contain it (an IP, a mail server). "" removes it.',
  )
const keywordAbsent = z
  .boolean()
  .optional()
  .describe('Sites and /health: true when the keyword must NOT be on the page ("Maintenance").')
const statusParts = z
  .array(z.string().max(200))
  .max(50)
  .optional()
  .describe(
    '"status" monitors: only an outage of these parts of the page counts ("Group › Name", as check_url lists them in parts); [] watches the whole page.',
  )
const timeout = z
  .number()
  .int()
  .min(1)
  .max(30)
  .optional()
  .describe('Seconds to wait for an answer (sites, /health). 10 by default.')
const grace = z
  .number()
  .int()
  .min(0)
  .max(86_400)
  .optional()
  .describe('Heartbeats: seconds of delay allowed before it counts as late. 1800 by default.')
const slowMs = z
  .number()
  .int()
  .min(0)
  .max(60_000)
  .optional()
  .describe(
    'Sites and /health: answers slower than this many milliseconds (100 to 60000) count as slow; several in a row raise "Monitor slow" (rule monitor_slow). 0 removes the line.',
  )
const runbook = z
  .string()
  .max(4000)
  .optional()
  .describe(
    'What to do when it goes down: shown on its emergency and in the first message, over the rule\'s runbook. Plain text. "" removes it.',
  )
/** The slow line as given: undefined keeps it, 0 removes it. */
function slowOf(value: unknown, kind: string): number | null | undefined {
  if (value === undefined) return undefined
  if (value === 0) return null
  if (!slowKind(kind)) throw new Error('Only sites and /health monitors have a slow line.')
  if (!isSlowMs(value)) throw new Error('slow_ms is 0 or from 100 to 60000 milliseconds.')
  return value
}
/** The runbook as given: undefined keeps it, "" removes it. */
function runbookOf(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  const clean = cleanRunbook(String(value))
  if (clean === undefined) throw new Error('A runbook has up to 4,000 characters.')
  return clean
}
const dailyAt = z
  .string()
  .optional()
  .describe('Heartbeats: expected once a day at HH:MM, in the organization time zone.')
const cron = z
  .string()
  .max(120)
  .optional()
  .describe('Heartbeats: a cron schedule, in the organization time zone.')

export const SETUP_TOOLS: Tool[] = [
  // Products and groups
  {
    name: 'rename_product',
    needs: [['products', 'write']],
    title: 'Rename a product',
    description:
      'Gives a product a new name. Its slug, and so its panel address, follows the name.',
    input: z.object({ product: oneProductInput, name: z.string().trim().min(1).max(80) }),
    writes: true,
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const updated = await updateProject(services().db, orgId, project.id, {
        name: String(input.name),
      })
      if (!updated) throw new Error('The product is gone.')
      return { product: { slug: updated.slug, name: updated.name } }
    },
  },
  {
    name: 'delete_product',
    needs: [
      ['products', 'write'],
      ['products', 'delete'],
    ],
    title: 'Delete a product',
    description:
      'Deletes a product with its sources, keys and monitors. Cannot be undone. confirm must be the product name exactly, as the panel asks.',
    input: z.object({
      product: oneProductInput,
      confirm: z.string().describe('The product name, typed again.'),
    }),
    deletes: true,
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      if (String(input.confirm).trim() !== project.name)
        throw new Error(`confirm must be "${project.name}".`)
      await deleteProject(services().db, orgId, project.id)
      return { deleted: project.slug }
    },
  },
  {
    name: 'create_group',
    needs: [['products', 'write']],
    title: 'Create a group of products',
    description: 'A saved group of products, such as "Main", that the panel can show together.',
    input: z.object({
      name: z.string().trim().min(1).max(80),
      products: z.array(z.string()).describe('Product slugs or names.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const projectIds = await productIds(orgId, input.products as string[])
      const group = await createGroup(services().db, orgId, {
        name: String(input.name),
        projectIds,
      })
      return { group: { slug: group.slug, name: group.name } }
    },
  },
  {
    name: 'update_group',
    needs: [['products', 'write']],
    title: 'Change a group',
    description: 'Renames a group or sets its products (the list given replaces the old one).',
    input: z.object({
      group: z.string().describe('Group slug or name, from list_products.'),
      name: z.string().trim().min(1).max(80).optional(),
      products: z
        .array(z.string())
        .optional()
        .describe('Product slugs or names; replaces the list.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const group = await oneGroup(orgId, String(input.group))
      const projectIds = input.products
        ? await productIds(orgId, input.products as string[])
        : group.project_ids
      const updated = await updateGroup(services().db, orgId, group.id, {
        name: (input.name as string | undefined) ?? group.name,
        projectIds,
      })
      if (!updated) throw new Error('The group is gone.')
      return { group: { slug: updated.slug, name: updated.name } }
    },
  },
  {
    name: 'delete_group',
    needs: [
      ['products', 'write'],
      ['products', 'delete'],
    ],
    title: 'Delete a group',
    description: 'Deletes a saved group. Its products stay.',
    input: z.object({ group: z.string().describe('Group slug or name.') }),
    deletes: true,
    async run(input, { orgId }) {
      const group = await oneGroup(orgId, String(input.group))
      await deleteGroup(services().db, orgId, group.id)
      return { deleted: group.slug }
    },
  },
  {
    name: 'set_area',
    needs: [['products', 'write']],
    title: "Turn a product's area off or on",
    description:
      'An area the product will not use (state "not_used") leaves the product page; "restore" brings it back as not set up. Areas: uptime, traffic, usage, errors, money, costs, logs.',
    input: z.object({
      product: oneProductInput,
      area: z.enum(AREAS),
      state: z.enum(['not_used', 'restore']),
    }),
    writes: true,
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      await setProjectArea(
        services().db,
        orgId,
        project.id,
        input.area as (typeof AREAS)[number],
        input.state === 'not_used' ? 'dismissed' : null,
      )
      return { product: project.slug, area: input.area, state: input.state }
    },
  },

  // Sources and keys
  {
    name: 'update_source',
    needs: [['sources', 'write']],
    title: 'Change a source',
    description:
      "Renames a source, changes its platform (where its code runs) or its rate limit: items a second it may send on average before the ingest answers 429 (null: the install's default, 0: no limit). ingest_usage shows what each source sent and had refused.",
    input: z.object({
      product: oneProductInput,
      source: sourceInput,
      name: z.string().trim().min(1).max(80).optional(),
      platform: z.enum(SOURCE_PLATFORMS).optional(),
      rateLimit: z
        .number()
        .int()
        .min(0)
        .max(MAX_RATE_LIMIT)
        .nullable()
        .optional()
        .describe("Items a second; null goes back to the install's default; 0 means no limit."),
      logSample: z
        .number()
        .min(0)
        .max(1)
        .nullable()
        .optional()
        .describe(
          'Share of logs below warn kept, 0 to 1; null or 1 keeps all. Warn and above always stay.',
        ),
      spanSample: z
        .number()
        .min(0)
        .max(1)
        .nullable()
        .optional()
        .describe(
          'Share of traces kept, by trace id, 0 to 1; null or 1 keeps all. Spans with an error always stay.',
        ),
      dropRules: z
        .array(
          z.object({
            kind: z.enum(RULE_KINDS),
            field: z
              .string()
              .describe(
                'events: event, path, host. logs: level, service, body, pattern (an id from search_logs groupBy pattern, with equals). spans: name, service.',
              ),
            op: z.enum(RULE_OPS),
            value: z.string().min(1).max(500),
          }),
        )
        .max(MAX_DROP_RULES)
        .optional()
        .describe(
          'Replaces the drop rules: items that match are left out and counted. [] removes them. Events are never sampled, only dropped by rule.',
        ),
      maskRules: z
        .array(
          z.object({
            kind: z.enum(MASK_KINDS),
            value: z.string().min(1).max(100),
          }),
        )
        .max(MAX_MASK_RULES)
        .optional()
        .describe(
          'Replaces what this source masks on top of the defaults, in log lines and spans. attribute: the value of any attribute with this name becomes [secret]. prefix (3+ characters): any word starting with it becomes [key]. [] removes them.',
        ),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { project, source } = await oneSource(
        orgId,
        String(input.product),
        String(input.source),
      )
      const { db } = services()
      await renameSource(db, orgId, source.id, {
        name: (input.name as string | undefined) ?? source.name,
        platform: (input.platform as string | undefined) ?? source.platform,
      })
      const rateLimit =
        input.rateLimit === undefined ? source.rate_limit : (input.rateLimit as number | null)
      if (input.rateLimit !== undefined) await setSourceRateLimit(db, orgId, source.id, rateLimit)
      let rules = source.ingest_rules
      if (
        input.logSample !== undefined ||
        input.spanSample !== undefined ||
        input.dropRules !== undefined ||
        input.maskRules !== undefined
      ) {
        const share = (value: unknown, before: number | undefined) =>
          value === undefined ? before : value === null || value === 1 ? undefined : value
        const wanted = {
          logSample: share(input.logSample, rules.logSample),
          spanSample: share(input.spanSample, rules.spanSample),
          drop: input.dropRules === undefined ? rules.drop : input.dropRules,
          mask: input.maskRules === undefined ? rules.mask : input.maskRules,
        }
        rules = (await setSourceRules(db, orgId, source.id, wanted)) ?? rules
        const asked = Array.isArray(input.dropRules) ? input.dropRules.length : 0
        if (input.dropRules !== undefined && (rules.drop?.length ?? 0) < asked) {
          throw new Error(
            'Some drop rules were not valid and were left out: check each field against its kind.',
          )
        }
        const masks = Array.isArray(input.maskRules) ? input.maskRules.length : 0
        if (input.maskRules !== undefined && (rules.mask?.length ?? 0) < masks) {
          throw new Error(
            'Some mask rules were not valid or repeated and were left out: a prefix needs 3 characters and no spaces.',
          )
        }
      }
      return {
        product: project.slug,
        source: {
          id: source.id,
          name: input.name ?? source.name,
          platform: input.platform ?? source.platform,
          rateLimit,
          rules,
        },
      }
    },
  },
  {
    name: 'use_source_for_area',
    needs: [['sources', 'write']],
    title: 'Use a source for one more area',
    description:
      'A source that already sends one kind of data (page views, errors, events or logs) starts feeding another area too, with the same key. Call source_setup after for the code of that area.',
    input: z.object({
      product: oneProductInput,
      source: sourceInput,
      area: z.enum(SOURCE_AREAS),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { project, source } = await oneSource(
        orgId,
        String(input.product),
        String(input.source),
      )
      const { db } = services()
      await addSourceArea(db, orgId, source.id, String(input.area))
      await setProjectArea(
        db,
        orgId,
        project.id,
        input.area as (typeof SOURCE_AREAS)[number],
        'set_up',
      )
      return { product: project.slug, source: source.name, area: input.area }
    },
  },
  {
    name: 'set_visitor_mode',
    needs: [['sources', 'write']],
    title: 'How a source counts visitors',
    description:
      '"daily" (default, no cookie: a visitor is new each day) or "persistent" (counts returning visitors with a first-party id). The traffic code from source_setup follows it.',
    input: z.object({
      product: oneProductInput,
      source: sourceInput,
      mode: z.enum(['daily', 'persistent']),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { project, source } = await oneSource(
        orgId,
        String(input.product),
        String(input.source),
      )
      await setSourceVisitorMode(
        services().db,
        orgId,
        source.id,
        input.mode as 'daily' | 'persistent',
      )
      return { product: project.slug, source: source.name, mode: input.mode }
    },
  },
  {
    name: 'delete_source',
    needs: [
      ['sources', 'write'],
      ['sources', 'delete'],
    ],
    title: 'Delete a source',
    description:
      'Deletes a source and its keys: what still sends with them is refused. Data already received stays.',
    input: z.object({ product: oneProductInput, source: sourceInput }),
    deletes: true,
    async run(input, { orgId }) {
      const { project, source } = await oneSource(
        orgId,
        String(input.product),
        String(input.source),
      )
      await deleteSource(services().db, orgId, source.id)
      return { product: project.slug, deleted: source.name }
    },
  },
  {
    name: 'list_keys',
    needs: [
      ['sources', 'read'],
      ['keys', 'read'],
    ],
    title: "A source's keys",
    description:
      'The keys of a source that still work: the current one, and old ones still inside their overlap after a rotation (with when they stop).',
    input: z.object({ product: oneProductInput, source: sourceInput }),
    async run(input, { orgId }) {
      const { project, source } = await oneSource(
        orgId,
        String(input.product),
        String(input.source),
      )
      const keys = await listSourceKeys(services().db, orgId, source.id)
      return {
        product: project.slug,
        source: source.name,
        keys: keys.map((k) => ({
          id: k.id,
          publicKey: k.public_key,
          current: k.revoked_at === null,
          stopsAt: k.revoked_at,
          createdAt: k.created_at,
        })),
      }
    },
  },
  {
    name: 'rotate_key',
    needs: [
      ['sources', 'read'],
      ['keys', 'write'],
    ],
    title: "Replace a source's key",
    description:
      'Makes a new key for a source. The old one keeps working for the overlap chosen (now, hour, day or week), so the app can be redeployed with the new one first. Returns the new key; source_setup gives the code with it.',
    input: z.object({
      product: oneProductInput,
      source: sourceInput,
      overlap: z
        .enum(['now', 'hour', 'day', 'week'])
        .describe('How long the old key keeps working.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { project, source } = await oneSource(
        orgId,
        String(input.product),
        String(input.source),
      )
      const ms = ROTATE_OVERLAPS[input.overlap as keyof typeof ROTATE_OVERLAPS]
      const key = await rotateSourceKey(
        services().db,
        orgId,
        source.id,
        ms === 0 ? null : new Date(Date.now() + ms),
      )
      return {
        product: project.slug,
        source: source.name,
        publicKey: key,
        oldKeyWorksFor: input.overlap,
      }
    },
  },
  {
    name: 'stop_old_key',
    needs: [
      ['sources', 'read'],
      ['keys', 'write'],
    ],
    title: 'Stop an old key now',
    description:
      'Stops an old key still inside its overlap after a rotation. The current key cannot be stopped this way.',
    input: z.object({
      product: oneProductInput,
      source: sourceInput,
      key: z.string().describe('The key id, from list_keys.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { project, source } = await oneSource(
        orgId,
        String(input.product),
        String(input.source),
      )
      const keys = await listSourceKeys(services().db, orgId, source.id)
      const key = keys.find((k) => k.id === input.key || k.public_key === input.key)
      if (!key) throw new Error('No working key with that id on this source. Call list_keys.')
      if (key.revoked_at === null)
        throw new Error('That is the current key: rotate_key replaces it.')
      await stopOldKey(services().db, orgId, key.id)
      return { product: project.slug, source: source.name, stopped: key.id }
    },
  },

  // Monitors
  {
    name: 'create_monitor',
    needs: [['monitors', 'write']],
    title: 'Create a monitor',
    description:
      'Watches a product: "site" (a page must answer), "health" (a /health endpoint must answer 2xx), "heartbeat" (a job must call its address on time; the answer has the address to call), "tcp" (a port must accept connections), "udp" (a service must answer the payload sent, such as a SIP OPTIONS), "dns" (a name must resolve, host and record_type; a "DNS answer changed" notice goes out when its records change), "ping" (a host must answer ICMP echo, host only) or "status" (a provider the product depends on, read from its status page: give provider, or url for another Statuspage, incident.io or Datadog status page; its outages are provider_down signals; parts limits them to the parts the product uses, listed by check_url). Sites, /health, TCP, UDP and DNS can also require text in the answer (keyword). Takes a runbook (what to do when it goes down) and slow_ms (its slow line). Returns the existing monitor when the product already watches that address, or has a heartbeat with that name (existed: true).',
    input: z.object({
      product: oneProductInput,
      kind: z.enum(['site', 'health', 'heartbeat', 'tcp', 'udp', 'status', 'dns', 'ping']),
      provider: z
        .enum(STATUS_PROVIDERS.map((p) => p.key) as [string, ...string[]])
        .optional()
        .describe('"status" monitors: a known provider; its address and name are filled in.'),
      name: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .optional()
        .describe('Short, such as "Site", "API" or "Nightly backup". Required but for providers.'),
      url: z
        .string()
        .max(2000)
        .optional()
        .describe('Sites, /health and other status pages: the full address.'),
      host,
      port,
      record_type: recordType,
      payload,
      sip_options: sipOptionsInput,
      keyword,
      keyword_absent: keywordAbsent,
      parts: statusParts,
      interval,
      timeout,
      grace,
      daily_at: dailyAt,
      cron,
      source: z.string().optional().describe('Optional: the source of this product it checks.'),
      runbook,
      slow_ms: slowMs,
      used_by: z
        .array(z.string())
        .max(100)
        .optional()
        .describe(
          '"status" monitors: other products (slug or name) that use this provider; their emergencies and messages then say when it is down. On a change, the full list ([] for none).',
        ),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = await oneProduct(orgId, String(input.product))
      const kind = input.kind as MonitorKind
      const heartbeat = kind === 'heartbeat'
      const port = kind === 'tcp' || kind === 'udp'
      const provider = STATUS_PROVIDERS.find((p) => p.key === input.provider)
      if (provider && kind !== 'status') throw new Error('provider is for "status" monitors.')
      const url = heartbeat
        ? null
        : kind === 'ping'
          ? checkedPing(input.host as string | undefined)
          : kind === 'dns'
            ? checkedDns(input.host as string | undefined, input.record_type as string | undefined)
            : port
              ? checkedTarget(
                  kind,
                  input.host as string | undefined,
                  input.port as number | undefined,
                )
              : (provider?.url ?? checkedUrl(input.url as string | undefined))
      const checks = answerChecks(kind, url, input)
      const name = String(input.name ?? provider?.name ?? '').trim()
      if (!name) throw new Error('Give the monitor a name.')
      const existing = (await listOrgMonitors(db, orgId)).find(
        (m) =>
          m.project_id === project.id &&
          m.kind === kind &&
          (heartbeat ? m.name.toLowerCase() === name.toLowerCase() : m.url === url),
      )
      if (existing) return { existed: true, product: project.slug, monitor: monitorView(existing) }
      const schedule = heartbeat
        ? await scheduleOf(orgId, input as { daily_at?: string; cron?: string })
        : null
      const sourceId = input.source
        ? (await oneSource(orgId, project.slug, String(input.source))).source.id
        : null
      const monitor = await createMonitor(db, orgId, project.id, {
        name,
        kind,
        url,
        intervalSeconds: schedule
          ? 86_400
          : ((input.interval as number | undefined) ?? (kind === 'status' ? 300 : 60)),
        graceSeconds: heartbeat ? ((input.grace as number | undefined) ?? 1800) : 0,
        timeoutSeconds: (input.timeout as number | undefined) ?? 10,
        schedule,
        sourceId,
        payload: checks.payload ?? null,
        keyword: checks.keyword ?? null,
        keywordAbsent: checks.keywordAbsent ?? false,
        runbook: runbookOf(input.runbook) ?? null,
        slowMs: slowOf(input.slow_ms, kind) ?? null,
        statusParts: kind === 'status' ? ((input.parts as string[] | undefined) ?? []) : [],
      })
      if (!monitor) throw new Error('The product is gone.')
      const usedBy =
        kind === 'status' && Array.isArray(input.used_by)
          ? await setUsers(orgId, monitor.id, input.used_by as string[])
          : []
      await setProjectArea(db, orgId, project.id, 'uptime', 'set_up')
      return {
        existed: false,
        product: project.slug,
        monitor: monitorView(monitor),
        ...(usedBy.length > 0 ? { used_by: usedBy } : {}),
        url: `${panelUrl(services().env.OCTADASH_URL)}/p/${project.slug}/uptime`,
      }
    },
  },
  {
    name: 'update_monitor',
    needs: [['monitors', 'write']],
    title: 'Change a monitor',
    description:
      'Changes what was given and keeps the rest: name, address (url, host and port for TCP and UDP, host and record_type for DNS, host for ping), payload, keyword ("" removes it), the parts of a status page (parts; [] for the whole page), interval, timeout, grace, the heartbeat schedule (daily_at or cron; every_interval: true goes back to an interval), the runbook ("" removes it), the slow line (slow_ms; 0 removes it), or pauses it. The kind is fixed.',
    input: z.object({
      monitor: monitorInput,
      product: z.string().optional().describe('Product slug or name, when the name is not unique.'),
      name: z.string().trim().min(1).max(80).optional(),
      url: z.string().max(2000).optional(),
      host,
      port,
      record_type: recordType,
      payload,
      sip_options: sipOptionsInput,
      keyword,
      keyword_absent: keywordAbsent,
      parts: statusParts,
      interval,
      timeout,
      grace,
      daily_at: dailyAt,
      cron,
      every_interval: z
        .boolean()
        .optional()
        .describe('Heartbeats: drop the schedule, expect a beat every interval.'),
      paused: z.boolean().optional().describe('true pauses the checks, false resumes them.'),
      runbook,
      slow_ms: slowMs,
      used_by: z
        .array(z.string())
        .max(100)
        .optional()
        .describe(
          '"status" monitors: other products (slug or name) that use this provider; their emergencies and messages then say when it is down. On a change, the full list ([] for none).',
        ),
    }),
    writes: true,
    async run(input, { orgId }) {
      const current = await oneMonitor(
        orgId,
        String(input.monitor),
        input.product as string | undefined,
      )
      const heartbeat = current.kind === 'heartbeat'
      const kind = current.kind
      const port = kind === 'tcp' || kind === 'udp'
      const before = parsePortTarget(current.url)
      const dnsBefore = parseDnsTarget(current.url)
      const url = heartbeat
        ? current.url
        : kind === 'ping'
          ? input.host === undefined
            ? current.url
            : checkedPing(input.host as string)
          : kind === 'dns'
            ? input.host === undefined && input.record_type === undefined
              ? current.url
              : checkedDns(
                  (input.host as string | undefined) ?? dnsBefore?.host,
                  (input.record_type as string | undefined) ?? dnsBefore?.type,
                )
            : port
              ? input.host === undefined && input.port === undefined
                ? current.url
                : checkedTarget(
                    kind,
                    (input.host as string | undefined) ?? before?.host,
                    (input.port as number | undefined) ?? before?.port,
                  )
              : input.url === undefined
                ? current.url
                : checkedUrl(input.url as string)
      const checks = answerChecks(kind, url, input)
      const schedule =
        heartbeat && (input.daily_at || input.cron)
          ? await scheduleOf(orgId, input as { daily_at?: string; cron?: string })
          : heartbeat && input.every_interval
            ? null
            : undefined
      // A heartbeat back on an interval from a daily schedule starts at an hour.
      const intervalSeconds = schedule
        ? 86_400
        : ((input.interval as number | undefined) ??
          (schedule === null && current.schedule ? 3600 : current.interval_seconds))
      const updated = await updateMonitor(services().db, orgId, current.id, {
        name: (input.name as string | undefined) ?? current.name,
        url,
        intervalSeconds,
        graceSeconds: (input.grace as number | undefined) ?? current.grace_seconds,
        timeoutSeconds: input.timeout as number | undefined,
        schedule,
        paused: input.paused as boolean | undefined,
        runbook: runbookOf(input.runbook),
        slowMs: slowOf(input.slow_ms, kind),
        ...checks,
        statusParts: kind === 'status' ? (input.parts as string[] | undefined) : undefined,
      })
      if (!updated) throw new Error('The monitor is gone.')
      const usedBy = Array.isArray(input.used_by)
        ? kind === 'status'
          ? await setUsers(orgId, current.id, input.used_by as string[])
          : (() => {
              throw new Error('used_by is for "status" monitors.')
            })()
        : undefined
      return { monitor: monitorView(updated), ...(usedBy ? { used_by: usedBy } : {}) }
    },
  },
  {
    name: 'set_slo',
    needs: [['monitors', 'write']],
    title: 'Set a service level target',
    description:
      'Sets the availability a product or one of its monitors promises over a month (SLO), in percent: 99.9 allows 43 minutes down in 30 days. With monitor, that monitor only; without, the product (its monitors without their own target answer to it). target null removes it. service_levels reports against it.',
    input: z.object({
      product: oneProductInput,
      monitor: z.string().optional().describe('Monitor name or id; leave out for the product.'),
      target: z
        .number()
        .gt(0)
        .lt(100)
        .nullable()
        .describe('Percent, up to 3 decimals: 99.9, 99.95. null removes the target.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const target = input.target as number | null
      if (target !== null && !isSloTarget(target)) {
        throw new Error('The target is a percent between 0 and 100 with at most 3 decimals.')
      }
      const { db } = services()
      if (input.monitor) {
        const monitor = await oneMonitor(orgId, String(input.monitor), project.slug)
        if (monitor.project_id !== project.id)
          throw new Error('That monitor is in another product.')
        await setMonitorSlo(db, orgId, monitor.id, target)
        return { product: project.slug, monitor: monitor.name, target }
      }
      await setProductSlo(db, orgId, project.id, target)
      return { product: project.slug, target }
    },
  },
  {
    name: 'set_browser_address',
    needs: [['products', 'write']],
    title: "Set a product's own address for the page script",
    description:
      "Optional. Serves the page script and its data from the product's own domain, so ad blockers that block analytics domains by name keep counting. Either a subdomain pointed at the ingest (https://e.example.com: a DNS record plus that domain on the ingest service) or a path the app proxies to the ingest (https://example.com/m, for example a Next.js rewrite of /m/:path* to the ingest). It loads the script through the address first and saves only when that works; source_setup then gives the script tag with it. Empty clears it.",
    input: z.object({
      product: oneProductInput,
      address: z
        .string()
        .max(500)
        .describe('https address, or "" to go back to the ingest address.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const project = await oneProduct(orgId, String(input.product))
      const result = await saveBrowserAddress(orgId, project.id, String(input.address))
      if (!result.ok) throw new Error(BROWSER_ADDRESS_ERRORS[result.reason])
      return {
        product: project.slug,
        browserAddress: result.address,
        next: result.address
          ? 'Call source_setup again for the script tag with this address and update the app.'
          : 'Back to the ingest address. Call source_setup again for the script tag.',
      }
    },
  },
  {
    name: 'check_url',
    needs: [['monitors', 'write']],
    title: 'Check an address now',
    description:
      'One real check, as the monitor would do it. Status pages: what the provider says, and every part the page lists (for create_monitor\'s parts). Sites and /health: status, response time, certificate days left and whether http goes to https. TCP and UDP (kind "tcp" or "udp" with host and port): whether the port accepts or the service answers the payload, and the start of what it answered. DNS (kind "dns" with host and record_type): the records it answers now. Ping (kind "ping" with host): whether it answers and the round trip. Use it before create_monitor.',
    input: z.object({
      url: z.string().max(2000).optional().describe('Sites and /health: the full address.'),
      kind: z
        .enum(['site', 'health', 'tcp', 'udp', 'status', 'dns', 'ping'])
        .optional()
        .describe(
          '"health" expects a 2xx from a /health endpoint; "status" reads a provider\'s status page. "site" by default.',
        ),
      host,
      port,
      record_type: recordType,
      payload,
      sip_options: sipOptionsInput,
      keyword,
      keyword_absent: keywordAbsent,
      parts: statusParts,
      timeout,
    }),
    async run(input) {
      const kind =
        (input.kind as 'site' | 'health' | 'tcp' | 'udp' | 'status' | 'dns' | 'ping' | undefined) ??
        'site'
      const timeoutMs = ((input.timeout as number | undefined) ?? 10) * 1000
      const allowPrivate = services().env.OCTADASH_UPTIME_ALLOW_PRIVATE
      if (kind === 'ping') {
        const target = checkedPing(input.host as string | undefined)
        const result = await checkPing(target, { timeoutMs, allowPrivate })
        return {
          target: describeTarget(target),
          up: result.up,
          averageMs: result.durationMs,
          error: result.error ?? null,
          ip: result.ip,
        }
      }
      if (kind === 'dns') {
        const target = checkedDns(
          input.host as string | undefined,
          input.record_type as string | undefined,
        )
        const result = await checkDns(target, {
          timeoutMs,
          expected: (input.keyword as string | undefined)?.trim() || null,
        })
        return {
          target: describeTarget(target),
          up: result.up,
          durationMs: result.durationMs,
          error: result.error ?? null,
          records: result.records,
        }
      }
      if (kind === 'tcp' || kind === 'udp') {
        const target = checkedTarget(
          kind,
          input.host as string | undefined,
          input.port as number | undefined,
        )
        const checks = answerChecks(kind, target, input)
        const result = await checkPort(target, {
          timeoutMs,
          payload: checks.payload ?? null,
          keyword: checks.keyword ?? null,
          allowPrivate,
        })
        return {
          target: describeTarget(target),
          up: result.up,
          durationMs: result.durationMs,
          error: result.error ?? null,
          ip: result.ip,
          answered: result.answer?.body ?? null,
        }
      }
      const url = checkedUrl(input.url as string | undefined)
      const checks = answerChecks(kind, url, input)
      if (kind === 'status') {
        const chosen = (input.parts as string[] | undefined) ?? []
        const [result, page] = await Promise.all([
          checkUrl(url, { kind: 'status', timeoutMs, allowPrivate, statusParts: chosen }),
          readStatusParts(url, { timeoutMs, allowPrivate }),
        ])
        return {
          url,
          up: result.up,
          durationMs: result.durationMs,
          error: result.error ?? null,
          provider: result.answer?.body ? safeJson(result.answer.body) : null,
          // Every part the page lists, to choose from for create_monitor's parts.
          parts: page?.parts.map((part) => ({ part: partLabel(part), status: part.status })) ?? [],
        }
      }
      const result = await checkUrl(url, {
        kind: kind === 'health' ? 'health' : 'site',
        timeoutMs,
        deep: true,
        allowPrivate,
        keyword: checks.keyword ? { text: checks.keyword, absent: checks.keywordAbsent } : null,
      })
      return {
        url,
        up: result.up,
        status: result.status,
        durationMs: result.durationMs,
        error: result.error ?? null,
        certificate: result.tls
          ? { trusted: result.tls.trusted, daysLeft: result.tls.daysLeft }
          : null,
        httpsRedirect: result.httpsRedirect,
      }
    },
  },
  {
    name: 'delete_monitor',
    needs: [
      ['monitors', 'write'],
      ['monitors', 'delete'],
    ],
    title: 'Delete a monitor',
    description: 'Stops and deletes a monitor. This cannot be undone.',
    input: z.object({
      monitor: monitorInput,
      product: z.string().optional().describe('Product slug or name, when the name is not unique.'),
    }),
    deletes: true,
    async run(input, { orgId }) {
      const current = await oneMonitor(
        orgId,
        String(input.monitor),
        input.product as string | undefined,
      )
      await deleteMonitor(services().db, orgId, current.id)
      const project = (await listProjects(services().db, orgId)).find(
        (p) => p.id === current.project_id,
      )
      return { deleted: current.name, product: project?.slug ?? null }
    },
  },
]

/** Sets the products that use a provider monitor, from slugs or names; returns their slugs. */
async function setUsers(orgId: string, monitorId: string, chosen: string[]): Promise<string[]> {
  const projects = await Promise.all(chosen.map((name) => oneProduct(orgId, String(name))))
  const ids = await setMonitorUsers(
    services().db,
    orgId,
    monitorId,
    projects.map((p) => p.id),
  )
  return projects.filter((p) => ids.includes(p.id)).map((p) => p.slug)
}
