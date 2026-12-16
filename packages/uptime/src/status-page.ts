/**
 * A provider's public status page, read as the Statuspage JSON that Atlassian
 * Statuspage and incident.io both serve at `/api/v2/summary.json`. The
 * provider says how it is; Octadash only reads it.
 */

/** none: all good; minor: degraded; major: partial outage; critical: down; maintenance: planned work. */
export type StatusIndicator = 'none' | 'minor' | 'major' | 'critical' | 'maintenance'

export interface ProviderStatus {
  indicator: StatusIndicator
  /** The provider's own words: "All Systems Operational", "Partial System Outage". */
  description: string
  /** Incidents not yet resolved, most recent first. */
  incidents: { name: string; status: string; impact: string; url: string | null }[]
  /** Components not operational, with their state. */
  components: { name: string; status: string }[]
}

/**
 * The providers people use most. `page`: their status page, read as
 * Statuspage JSON. `api`: no status page Octadash can read (Stripe's is not
 * served as JSON), so the provider's own API answering 2xx is what counts.
 * Any other Statuspage address works too.
 */
export const STATUS_PROVIDERS = [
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
    url: 'https://status.anthropic.com/api/v2/summary.json',
  },
  {
    key: 'vercel',
    name: 'Vercel',
    reads: 'page',
    url: 'https://www.vercel-status.com/api/v2/summary.json',
  },
  {
    key: 'cloudflare',
    name: 'Cloudflare',
    reads: 'page',
    url: 'https://www.cloudflarestatus.com/api/v2/summary.json',
  },
  {
    key: 'github',
    name: 'GitHub',
    reads: 'page',
    url: 'https://www.githubstatus.com/api/v2/summary.json',
  },
  {
    key: 'supabase',
    name: 'Supabase',
    reads: 'page',
    url: 'https://status.supabase.com/api/v2/summary.json',
  },
  {
    key: 'asaas',
    name: 'Asaas',
    reads: 'page',
    url: 'https://status.asaas.com/api/v2/summary.json',
  },
  {
    key: 'revenuecat',
    name: 'RevenueCat',
    reads: 'page',
    url: 'https://status.revenuecat.com/api/v2/summary.json',
  },
  { key: 'stripe', name: 'Stripe', reads: 'api', url: 'https://api.stripe.com/healthcheck' },
] as const

export type StatusProvider = (typeof STATUS_PROVIDERS)[number]

/** A provider watched by its API answering, not by a status page. */
export const readsApi = (url: string) =>
  STATUS_PROVIDERS.some((provider) => provider.reads === 'api' && provider.url === url)

const INDICATORS = new Set<StatusIndicator>(['none', 'minor', 'major', 'critical', 'maintenance'])
const OPEN = (status: unknown) =>
  typeof status === 'string' && !['resolved', 'postmortem', 'completed'].includes(status)

const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '')

/** Reads a summary.json; null when it is not one. */
export function readStatusPage(json: unknown): ProviderStatus | null {
  if (!json || typeof json !== 'object') return null
  const data = json as Record<string, unknown>
  const status = data.status as Record<string, unknown> | undefined
  const raw = status?.indicator
  if (typeof raw !== 'string') return null
  const incidents = (Array.isArray(data.incidents) ? data.incidents : [])
    .filter((i: Record<string, unknown>) => OPEN(i?.status))
    .slice(0, 5)
    .map((i: Record<string, unknown>) => ({
      name: text(i.name),
      status: text(i.status, 40),
      impact: text(i.impact, 40),
      url: typeof i.shortlink === 'string' ? i.shortlink : null,
    }))
  const components = (Array.isArray(data.components) ? data.components : [])
    .filter(
      (c: Record<string, unknown>) =>
        typeof c?.status === 'string' && c.status !== 'operational' && c.group !== true,
    )
    .slice(0, 10)
    .map((c: Record<string, unknown>) => ({ name: text(c.name), status: text(c.status, 40) }))
  return {
    indicator: INDICATORS.has(raw as StatusIndicator) ? (raw as StatusIndicator) : 'minor',
    description: text(status?.description),
    incidents,
    components,
  }
}

/** A partial or full outage is "down"; degraded and planned work stay up, with what the provider said. */
export const statusDown = (status: ProviderStatus) =>
  status.indicator === 'major' || status.indicator === 'critical'
