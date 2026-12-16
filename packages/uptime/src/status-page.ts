/**
 * A provider's public status page. Two shapes are read: the Statuspage JSON
 * that Atlassian Statuspage and incident.io both serve at
 * `/api/v2/summary.json`, and the `config.json` of a Datadog status page
 * (OpenRouter's). The provider says how it is; Octadash only reads it.
 */

/** none: all good; minor: degraded; major: partial outage; critical: down; maintenance: planned work. */
export type StatusIndicator = 'none' | 'minor' | 'major' | 'critical' | 'maintenance'

/** One part of the page (a component), with the group it sits under. */
export interface StatusPart {
  name: string
  /** The group's name, or null for a part at the top. */
  group: string | null
  /** operational, degraded_performance, partial_outage, major_outage or under_maintenance. */
  status: string
}

export interface ProviderStatus {
  indicator: StatusIndicator
  /** The provider's own words: "All Systems Operational", "Partial System Outage". */
  description: string
  /** Incidents not yet resolved, most recent first. */
  incidents: { name: string; status: string; impact: string; url: string | null }[]
  /** Components not operational, with their state. */
  components: { name: string; status: string }[]
}

/** What a page holds: how it is, and every part it lists, so some can be chosen. */
export interface StatusRead extends ProviderStatus {
  parts: StatusPart[]
}

/**
 * The providers people use most, each with the address of its status page's
 * JSON. Any other Statuspage, incident.io or Datadog status page works too.
 */
export const STATUS_PROVIDERS = [
  // Payments
  {
    key: 'stripe',
    name: 'Stripe',
    reads: 'page',
    url: 'https://www.stripestatus.com/api/v2/summary.json',
  },
  {
    key: 'asaas',
    name: 'Asaas',
    reads: 'page',
    url: 'https://status.asaas.com/api/v2/summary.json',
  },
  {
    key: 'mercadopago',
    name: 'Mercado Pago',
    reads: 'page',
    url: 'https://status.mercadopago.com/api/v2/summary.json',
  },
  {
    key: 'pagarme',
    name: 'Pagar.me',
    reads: 'page',
    url: 'https://status.pagar.me/api/v2/summary.json',
  },
  {
    key: 'revenuecat',
    name: 'RevenueCat',
    reads: 'page',
    url: 'https://status.revenuecat.com/api/v2/summary.json',
  },
  // AI
  {
    key: 'openai',
    name: 'OpenAI',
    reads: 'page',
    url: 'https://status.openai.com/api/v2/summary.json',
  },
  {
    key: 'anthropic',
    name: 'Anthropic',
    reads: 'page',
    url: 'https://status.claude.com/api/v2/summary.json',
  },
  {
    key: 'openrouter',
    name: 'OpenRouter',
    reads: 'page',
    url: 'https://status.openrouter.ai/config.json',
  },
  // Hosting and data
  {
    key: 'vercel',
    name: 'Vercel',
    reads: 'page',
    url: 'https://www.vercel-status.com/api/v2/summary.json',
  },
  {
    key: 'netlify',
    name: 'Netlify',
    reads: 'page',
    url: 'https://www.netlifystatus.com/api/v2/summary.json',
  },
  {
    key: 'render',
    name: 'Render',
    reads: 'page',
    url: 'https://status.render.com/api/v2/summary.json',
  },
  {
    key: 'flyio',
    name: 'Fly.io',
    reads: 'page',
    url: 'https://status.flyio.net/api/v2/summary.json',
  },
  {
    key: 'digitalocean',
    name: 'DigitalOcean',
    reads: 'page',
    url: 'https://status.digitalocean.com/api/v2/summary.json',
  },
  {
    key: 'cloudflare',
    name: 'Cloudflare',
    reads: 'page',
    url: 'https://www.cloudflarestatus.com/api/v2/summary.json',
  },
  {
    key: 'supabase',
    name: 'Supabase',
    reads: 'page',
    url: 'https://status.supabase.com/api/v2/summary.json',
  },
  {
    key: 'upstash',
    name: 'Upstash',
    reads: 'page',
    url: 'https://status.upstash.com/api/v2/summary.json',
  },
  // Tools
  {
    key: 'github',
    name: 'GitHub',
    reads: 'page',
    url: 'https://www.githubstatus.com/api/v2/summary.json',
  },
  {
    key: 'clerk',
    name: 'Clerk',
    reads: 'page',
    url: 'https://status.clerk.com/api/v2/summary.json',
  },
  {
    key: 'resend',
    name: 'Resend',
    reads: 'page',
    url: 'https://resend-status.com/api/v2/summary.json',
  },
  {
    key: 'twilio',
    name: 'Twilio',
    reads: 'page',
    url: 'https://status.twilio.com/api/v2/summary.json',
  },
  { key: 'expo', name: 'Expo', reads: 'page', url: 'https://status.expo.dev/api/v2/summary.json' },
  {
    key: 'sentry',
    name: 'Sentry',
    reads: 'page',
    url: 'https://status.sentry.io/api/v2/summary.json',
  },
] as const

export type StatusProvider = (typeof STATUS_PROVIDERS)[number]

/**
 * Addresses watched by an API answering instead of a page. Stripe was first
 * watched by `api.stripe.com/healthcheck`; monitors made then keep working,
 * while new ones read Stripe's status page.
 */
const API_ADDRESSES = new Set(['https://api.stripe.com/healthcheck'])

/** A provider watched by its API answering, not by a status page. */
export const readsApi = (url: string) => API_ADDRESSES.has(url)

/** Most parts a monitor may choose. */
export const STATUS_PARTS_MAX = 50

const INDICATORS = new Set<StatusIndicator>(['none', 'minor', 'major', 'critical', 'maintenance'])
const OPEN = (status: unknown) =>
  typeof status === 'string' && !['resolved', 'postmortem', 'completed'].includes(status)

const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '')
const list = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter(
    (item): item is Record<string, unknown> => !!item && typeof item === 'object',
  )

/** A part's status in Statuspage words, whatever the page called it. */
function partStatus(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.toLowerCase() : ''
  if (value === 'operational') return 'operational'
  if (value.includes('major')) return 'major_outage'
  if (value.includes('partial')) return 'partial_outage'
  if (value.includes('maintenance')) return 'under_maintenance'
  if (value.includes('degraded')) return 'degraded_performance'
  return value ? 'degraded_performance' : 'operational'
}

const RANK: Record<string, number> = {
  operational: 0,
  under_maintenance: 1,
  degraded_performance: 2,
  partial_outage: 3,
  major_outage: 4,
}
const INDICATOR_OF: StatusIndicator[] = ['none', 'maintenance', 'minor', 'major', 'critical']

/** The page's indicator from its worst part, for pages that do not give one. */
const indicatorOf = (parts: StatusPart[]) =>
  INDICATOR_OF[Math.max(0, ...parts.map((p) => RANK[p.status] ?? 0))] as StatusIndicator

const notOperational = (parts: StatusPart[]) =>
  parts
    .filter((p) => p.status !== 'operational')
    .slice(0, 10)
    .map((p) => ({ name: p.name, status: p.status }))

/** A Statuspage or incident.io summary.json. */
function readSummary(data: Record<string, unknown>): StatusRead | null {
  const status = data.status as Record<string, unknown> | undefined
  const raw = status?.indicator
  if (typeof raw !== 'string') return null
  const all = list(data.components)
  const groups = new Map<unknown, string>(
    all.filter((c) => c.group === true).map((c) => [c.id, text(c.name)]),
  )
  const parts: StatusPart[] = all
    .filter((c) => c.group !== true && typeof c.name === 'string')
    .map((c) => ({
      name: text(c.name),
      group: (typeof c.group_id === 'string' && groups.get(c.group_id)) || null,
      status: partStatus(c.status),
    }))
  const incidents = list(data.incidents)
    .filter((i) => OPEN(i.status))
    .slice(0, 5)
    .map((i) => ({
      name: text(i.name),
      status: text(i.status, 40),
      impact: text(i.impact, 40),
      url: typeof i.shortlink === 'string' ? i.shortlink : null,
    }))
  return {
    indicator: INDICATORS.has(raw as StatusIndicator) ? (raw as StatusIndicator) : 'minor',
    description: text(status?.description),
    incidents,
    components: notOperational(parts),
    parts,
  }
}

/** A Datadog status page's config.json: groups of components, no overall indicator. */
function readDatadog(data: Record<string, unknown>): StatusRead | null {
  if (!Array.isArray(data.components) || typeof data.pageType !== 'string') return null
  const parts: StatusPart[] = []
  for (const c of list(data.components)) {
    const inner = list(c.components)
    if (inner.length > 0) {
      for (const i of inner)
        if (typeof i.name === 'string')
          parts.push({
            name: text(i.name),
            group: text(c.name) || null,
            status: partStatus(i.status),
          })
    } else if (typeof c.name === 'string') {
      parts.push({ name: text(c.name), group: null, status: partStatus(c.status) })
    }
  }
  const incidents = list(data.incidents)
    .filter((i) => i.resolved !== true && OPEN(i.currentStatus))
    .slice(0, 5)
    .map((i) => ({
      name: text(i.title),
      status: text(i.currentStatus, 40),
      impact: '',
      url: null,
    }))
  const active = list(data.maintenances).some((m) => m.currentStatus === 'in_progress')
  const worst = indicatorOf(parts)
  const indicator = worst === 'none' && active ? 'maintenance' : worst
  return {
    indicator,
    description: text(data.description) || '',
    incidents,
    components: notOperational(parts),
    parts,
  }
}

/** Reads a status page's JSON; null when it is not one. */
export function readStatusPage(json: unknown): StatusRead | null {
  if (!json || typeof json !== 'object') return null
  const data = json as Record<string, unknown>
  return readSummary(data) ?? readDatadog(data)
}

/** A part's name as chosen: "Group › Name", or just the name at the top. */
export const partLabel = (part: Pick<StatusPart, 'name' | 'group'>) =>
  part.group ? `${part.group} › ${part.name}` : part.name

const OUTAGE = new Set(['partial_outage', 'major_outage'])

/**
 * A partial or full outage is "down"; degraded and planned work stay up, with
 * what the provider said. With parts chosen, only those count: the page down
 * for a part the product does not use is not this product's outage. A chosen
 * part the page no longer lists counts as up.
 */
export function statusDown(status: StatusRead, chosen: readonly string[] = []): boolean {
  if (chosen.length === 0) return status.indicator === 'major' || status.indicator === 'critical'
  const wanted = new Set(chosen)
  return status.parts.some(
    (p) => (wanted.has(partLabel(p)) || wanted.has(p.name)) && OUTAGE.has(p.status),
  )
}

/** The chosen parts that are not operational, for the emergency's words. */
export const chosenTrouble = (status: StatusRead, chosen: readonly string[]) => {
  const wanted = new Set(chosen)
  return status.parts
    .filter((p) => (wanted.has(partLabel(p)) || wanted.has(p.name)) && p.status !== 'operational')
    .map((p) => ({ name: partLabel(p), status: p.status }))
}
