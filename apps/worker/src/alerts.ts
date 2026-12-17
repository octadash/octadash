import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { decryptSecret, type Logger, uuidv7 } from '@octadash/core'
import { loadCostsWith } from '@octadash/costs/load'
import {
  type ActiveMonitor,
  activationRates,
  aiDayCosts,
  assignMonitoredSubdomains,
  type ChannelRow,
  chargeTraffic,
  chatStateOf,
  checkoutErrors,
  claimPendingIncidents,
  closeNotices,
  closeStaleMonitorIncidents,
  codeHostsDue,
  compileLogQuery,
  convertMinor,
  costTotalsByTag,
  countOpenFindings,
  type createClickHouse,
  crosses,
  currencyDigits,
  customerCostDays,
  customerHash,
  customerMrrNow,
  customerRevenueDays,
  type Db,
  deployAt,
  diskTrends,
  domainProofsDue,
  type EventRhythm,
  emailAccessBySender,
  emailSendersToCheck,
  emailWindowBySender,
  endedSubscriptions,
  errorRates,
  errorTotals,
  eventAlertValues,
  eventRhythms,
  existingProducts,
  FEWER_THAN_SEEN_DAYS,
  freeTierState,
  fxRates,
  getOrganizationSettings,
  hoursUntilFull,
  type IncidentKind,
  ignoredIssueIds,
  inactiveWeeks,
  incidentKeyUsed,
  isDomainProved,
  isProductionEnvironment,
  issueAccounts,
  issueHeads,
  issuesFirstSeen,
  keyEventRates,
  type LogRate,
  lastClosedByHand,
  latestCertDays,
  listActiveMonitors,
  listAllConnections,
  listCostBudgets,
  listCostHours,
  listCostShares,
  listDeploys,
  listEnabledChannels,
  listEventAlerts,
  listFindings,
  listKeyEvents,
  listLogSearches,
  listMetricAlerts,
  listOpenIncidentData,
  listOpenIncidentKeys,
  listProjects,
  listServiceWatches,
  listSignupEvents,
  listSubdomains,
  listUsagePrices,
  loginFailureHours,
  logMatches,
  logPatterns,
  logRates,
  markCodeHostFailing,
  markNotified,
  markSecurityRun,
  mergeIncidentData,
  metricCrosses,
  metricValues,
  monitorUsers,
  mrrMovements,
  NOTICE_KINDS,
  newCustomerSightings,
  newSevereFindings,
  npsOf,
  npsWindows,
  openChatMessages,
  openIncident,
  type PageviewNormal,
  type PendingIncident,
  PROOF_PREFIX,
  pageviewNormals,
  parseLogQuery,
  paymentDays,
  paymentRates,
  periodOf,
  personTargets,
  priceFor,
  priceUsage,
  productCodeRepos,
  productNames,
  productsDueForSecurity,
  productsWithEvent,
  providersDownNow,
  recentErrorProducts,
  recordDomainProofCheck,
  recordFindings,
  recordNotification,
  recordRepoScan,
  recordSubdomainScan,
  resolveIncident,
  ruleFor,
  SERVICE_WINDOW_MINUTES,
  type SignupNormal,
  salesPace,
  saveDkimCheck,
  searchVisits,
  serviceNormals,
  setChatState,
  setDnsAnswer,
  setProjectDomains,
  signupNormals,
  signupsAround,
  signupsByProduct,
  signupTraffic,
  startEscalation,
  stopChatMessage,
  subdomainScanDue,
  syncCodeRepos,
  syncOutages,
  syncSecurityIncidents,
  syncSeoIncident,
  takeEndedMaintenance,
  termsOn,
  type UsagePrice,
  usageDayItems,
  usageFrom,
} from '@octadash/db'
import {
  ACCESS_TAG_PATTERN,
  type AlertMessage,
  builtinIntegrations,
  type CodeHostClient,
  type CostShare,
  chatButtons,
  codeHostClient,
  costProvider,
  type HostAuth,
  moneyGateway,
  type NotificationIntegration,
  type SplitMode,
  splitCost,
} from '@octadash/integrations'
import type { LivePublisher, LiveTopic, ServicesHeardStore } from '@octadash/queue'
import {
  fetchExact,
  fetchHeaders,
  isPrivateAddress,
  lookForProof,
  probeTls,
} from '@octadash/uptime'
import type { PgBoss } from 'pg-boss'
import {
  DATABASE_PORTS,
  type ExactFetch,
  exposedFileFindings,
  type PortProbe,
  portFindings,
  probePort,
  sourceMapFindings,
} from './active-checks'
import { type AlertEvent, alertLocale, alertMessage, chatLine, takeLine } from './alert-text'
import { ACTIVATION_WEEKS, activationDropped, churnInvoluntary } from './cross-checks'
import {
  CHECKOUT_HOURS,
  type CustomerMonth,
  checkoutBroken,
  paidNotSeen,
  unprofitable,
} from './customer-signals'
import {
  type Advisory,
  createOsv,
  dependencyFindings,
  type Osv,
  type Pinned,
  parseLockfile,
  uniquePinned,
} from './dependencies'
import { accessBlocked, checkDkim, emailInTrouble, emailRates, isMailDomain } from './email-checks'
import {
  addDays,
  aiOutgrowsRevenue,
  CHARGE_SPAN_DEFAULT,
  chargeSpan,
  churnAfterErrors,
  quietCharges,
  weekOf,
} from './money-signals'
import { escalate } from './oncall'
import { personTopicOf, planPersonal, sendToPerson } from './person-alerts'
import { findQuiet, stillQuiet } from './quiet'
import {
  type CheckRun,
  emailFindings,
  expiryFinding,
  headerFindings,
  type Rdap,
  registeredDomain,
  resolverAnswersTxt,
  type TxtResolver,
  tlsAsset,
  tlsFindings,
} from './security-checks'
import { type OriginRead, pageReader, type ReadPage, readSite } from './seo'
import { seoFindings } from './seo-checks'
import { sendStatusMail } from './status-mail'
import {
  type CnameResolver,
  createPageReader,
  crtShHosts,
  type OrphanVerdict,
  orphanVerdict,
  type PageReader,
  subdomainFindings,
} from './subdomains'
import type { DnsEvent, SlowEvent, Transition } from './uptime'

/** Providers down now for the products of emergencies that opened; never stops a message. */
async function providersDownOf(
  db: Db,
  incidents: { project_id: string }[],
  event: AlertEvent,
): Promise<Map<string, string[]> | undefined> {
  if (event !== 'open') return undefined
  return providersDownNow(db, [...new Set(incidents.map((incident) => incident.project_id))]).catch(
    () => undefined,
  )
}

export const ALERT_QUEUES = {
  /** Sends what is due. Woken when an incident opens or closes, and every minute as a safety net. */
  notify: 'alerts-notify',
  /** Reads certificate expiry from the last checks. */
  certs: 'alerts-certs',
  /** Compares each product's errors with its normal. */
  errors: 'alerts-errors',
  /** Looks for key events that stopped arriving. */
  usage: 'alerts-usage',
  /** Looks for services (logs, traces, metrics) that went quiet. */
  services: 'alerts-services',
  /** Runs the saved Logs searches that have Alert on. */
  logs: 'alerts-logs',
  /** Counts the events of each event alert in its window. */
  events: 'alerts-events',
  /** Reads the metric of each metric alert over its window. */
  metrics: 'alerts-metrics',
  /** Payments failing, every minute. */
  money: 'alerts-money',
  /** Cost runaway, every 10 minutes: costs arrive hourly at best. */
  costs: 'alerts-costs',
  /** Budgets against this month's forecast, every hour: the forecast moves with the day's costs. */
  budgets: 'alerts-budgets',
  /** Sign-ups dropped, every hour: it compares whole days. */
  signups: 'alerts-signups',
  /** Page views against the server, every hour: it compares whole days. */
  pageviews: 'alerts-pageviews',
  /** People going inactive, once a day: it compares whole weeks. */
  inactive: 'alerts-inactive',
  /** Failed logins, every hour: the last hour against the week before. */
  logins: 'alerts-logins',
  /** Several products stopped sending events together, every 5 minutes. */
  quiet: 'alerts-quiet',
  /** Security checks, every 10 minutes for the products due (once a day each). */
  security: 'alerts-security',
  /** SEO checks and visits from search, every 10 minutes for the products due (once a day each). */
  seo: 'alerts-seo',
  /** Disks filling up, every 30 minutes: the line is drawn through hours. */
  disks: 'alerts-disks',
  /** New customers paid and not seen in the product, every 6 hours: it compares weeks. */
  paidNotSeen: 'alerts-paid-not-seen',
  /** Errors on the buying path while sales fell, every 15 minutes. */
  checkout: 'alerts-checkout',
  /** Paying customers who cost more than they pay, once a day: it reads 30 days. */
  unprofitable: 'alerts-unprofitable',
  /** E-mail bounces and complaints, every 15 minutes, over the last 24 hours. */
  email: 'alerts-email',
  /** DKIM records of the sending domains, hourly for those not checked in a day. */
  dkim: 'alerts-dkim',
} as const

/** The longest quiet spell a Log alert waits for before it closes, in minutes. */
const LONGEST_LOG_SILENCE = 60

/** The Error spike rule looks at this many minutes. */
export const SPIKE_WINDOW_MINUTES = 15

/** Deploys are judged this long after they went live, at most: a late look is a stale one. */
const DEPLOY_LOOK_GRACE_MS = 10 * 60_000
/** A "Deploy brought errors" signal ends by itself after this long. */
const DEPLOY_SIGNAL_MAX_MS = 86_400_000

/**
 * True when the errors after a deploy reach its rule: at least `errors`, and
 * `before` times those of the same minutes before it (a quiet product counts
 * one before, so a handful of new errors is not "infinitely more").
 */
export function broughtErrors(before: number, after: number, params: Record<string, number>) {
  const times = params.before ?? 3
  const least = params.errors ?? 10
  return after >= least && after >= times * Math.max(before, 1)
}

/** The Log volume rule looks at this many minutes. */
export const LOG_WINDOW_MINUTES = 15
/** Days of the last 7 with lines at this time before a product's logs have a normal. */
export const LOG_NORMAL_DAYS = 3

/**
 * Why a product's logs left their normal (see `log_volume` in RULE_DEFAULTS):
 * too many lines, too large a share of errors, or null when within.
 */
export function logsOffNormal(
  rate: Pick<LogRate, 'count' | 'errors' | 'normal' | 'normalErrorShare' | 'days'>,
  params: Record<string, number>,
): 'volume' | 'errors' | null {
  if (rate.days < LOG_NORMAL_DAYS || rate.count === 0) return null
  const times = params.times ?? 5
  if (rate.count >= (params.lines ?? 1000) && rate.count >= times * rate.normal) return 'volume'
  const share = rate.errors / rate.count
  if (
    rate.errors >= (params.errorLines ?? 50) &&
    share * 100 >= (params.errorShare ?? 10) &&
    share >= times * rate.normalErrorShare
  ) {
    return 'errors'
  }
  return null
}

/** A spike: at least `events` errors and `times` the normal. */
export function isSpike(count: number, normal: number, params: Record<string, number>) {
  return count >= (params.events ?? 20) && count >= (params.times ?? 5) * normal
}

/** The longest silence the rule waits for; an event rarer than that at this hour never counts as stopped. */
const LONGEST_WAIT_MINUTES = 24 * 60

/**
 * On how many of the last 7 days a key event must have arrived at this hour
 * before its silence means anything. One that comes a few times a week, at
 * any hour, has a normal only where it happened to fall: two sign-ups on
 * Monday evening would otherwise make Wednesday evening's quiet an emergency.
 * An event that steady watches itself; a rarer one needs an event alert with a
 * limit the person chooses.
 */
export const KEY_EVENT_STEADY_DAYS = 6

/**
 * Minutes of silence after which a key event counts as stopped: the time
 * `expected` of them normally take at this hour, and at least `silence`. Null
 * when the event is too rare at this hour to tell: not seen at this hour on
 * almost every day, or a wait over a day.
 */
export function stoppedAfter(
  rate: { normal: number; daysSeen: number },
  params: Record<string, number>,
) {
  if (rate.normal <= 0 || rate.daysSeen < KEY_EVENT_STEADY_DAYS) return null
  const wait = Math.max(params.silence ?? 30, ((params.expected ?? 5) / rate.normal) * 60)
  return wait > LONGEST_WAIT_MINUTES ? null : Math.ceil(wait)
}

/**
 * On how many of the last 7 days a service must have sent around this time
 * of day before its silence means anything. A web app that logs only when it
 * starts or fails sends on a few of them, and its quiet is good news, not an
 * outage.
 */
export const SERVICE_STEADY_DAYS = 6

/** The longest an automatic service is waited for: the window its normal is read in. */
const SERVICE_LONGEST_WAIT = SERVICE_WINDOW_MINUTES * 2

/**
 * Minutes of silence after which a service counts as quiet, or null when it
 * is not watched now: set off, or (automatic) not steady at this time. Fixed
 * waits its minutes at any hour. Automatic waits `longest` times the longest
 * quiet it had around this time on the last 7 days, and at least `silence`:
 * a worker that sends every minute fires after the minimum, while an API that
 * logs only the requests it gets has gaps of half an hour on normal days, and
 * a gap like those is not an outage. One quiet for longer than the window can
 * show is never judged on its own.
 */
export function serviceQuietAfter(
  normal: { daysSeen: number; longestQuiet: number },
  params: Record<string, number>,
  watch?: { mode: 'off' | 'fixed'; minutes: number | null },
) {
  if (watch?.mode === 'off') return null
  if (watch?.mode === 'fixed') return watch.minutes
  if (normal.daysSeen < SERVICE_STEADY_DAYS) return null
  const wait = Math.max(params.silence ?? 10, (params.longest ?? 2) * normal.longestQuiet)
  return wait > SERVICE_LONGEST_WAIT ? null : Math.ceil(wait)
}

export const SEND_TIMEOUT_MS = 15_000

export const notifiers = new Map(
  builtinIntegrations
    .filter((i): i is NotificationIntegration => i.kind === 'notification')
    .map((i) => [i.id, i]),
)

export interface Delivery {
  channel: ChannelRow
  event: AlertEvent
  incidents: PendingIncident[]
}

/**
 * Who gets what: each incident goes to the channels its rule names, or to every
 * enabled channel of its organization when the rule names none. Incidents for
 * the same channel and event become one delivery, so an outage that takes ten
 * products down is one message per channel. Notices go apart from emergencies.
 */
export function planDeliveries(incidents: PendingIncident[], channels: ChannelRow[]): Delivery[] {
  const byKey = new Map<string, Delivery>()
  for (const incident of incidents) {
    const event: AlertEvent = incident.resolved_at ? 'resolve' : 'open'
    const targets = channels.filter(
      (channel) =>
        channel.org_id === incident.org_id &&
        (incident.channel_ids === null || incident.channel_ids.includes(channel.id)),
    )
    for (const channel of targets) {
      // A notice (a new issue) never shares a message with an emergency.
      const key = `${channel.id}:${event}:${NOTICE_KINDS.includes(incident.kind as IncidentKind)}`
      const delivery = byKey.get(key) ?? { channel, event, incidents: [] }
      delivery.incidents.push(incident)
      byKey.set(key, delivery)
    }
  }
  return [...byKey.values()]
}

/** Whether a message can carry "I'm on it" and "Resolved": emergencies that opened, not notices. */
export function actionable(event: AlertEvent, incidents: PendingIncident[]) {
  return (
    event === 'open' &&
    incidents.some((incident) => !NOTICE_KINDS.includes(incident.kind as IncidentKind))
  )
}

/**
 * Whether a failed chat edit may work on a later try: the chat was slow, down
 * (5xx) or asked to slow down (429, 408), or the network failed. Anything
 * else (the message deleted, the bot removed, the channel's settings broken)
 * will fail the same way every time.
 */
export function chatMayRecover(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status
  if (typeof status === 'number') return status === 408 || status === 429 || status >= 500
  const name = (err as { name?: unknown } | null)?.name
  return (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    (err instanceof TypeError && /fetch failed/i.test(err.message))
  )
}

/** The channel's settings with its secrets decrypted, ready for the integration. */
export function channelConfig(
  channel: Pick<ChannelRow, 'config' | 'secrets'>,
  secret: string,
): Record<string, unknown> {
  const config = { ...((channel.config as Record<string, unknown>) ?? {}) }
  for (const [key, value] of Object.entries((channel.secrets as Record<string, string>) ?? {})) {
    config[key] = decryptSecret(value, secret)
  }
  return config
}

/** An issue the errors writer just created. */
export interface NewIssue {
  orgId: string
  projectId: string
  issueId: string
  type: string
  value: string
  culprit: string
}

export interface AlertsDeps {
  db: Db
  clickhouse: ReturnType<typeof createClickHouse>
  boss: PgBoss
  secret: string
  panelUrl: string
  log: Logger
  /** Tells open screens that incidents or monitors changed. */
  live?: LivePublisher
  fetch?: typeof fetch
  now?: () => Date
  /**
   * Looks around when a site or API goes down (DNS, certificate, control
   * addresses), so the emergency page can say what Octadash ruled out.
   */
  diagnose?: (transition: Transition) => Promise<Record<string, unknown> | null>
  /**
   * A ping and the route to an address, run after a monitor went down
   * (without delaying the emergency) and kept on it as `evidence`.
   */
  evidence?: (address: string) => Promise<Record<string, unknown> | null>
  /** When each service last sent; without it the "service went quiet" check does nothing. */
  servicesHeard?: ServicesHeardStore
  /** When each product last sent an event; without it "Products stopped together" does nothing. */
  eventsHeard?: ServicesHeardStore
  /** DNS and the registries, for the security checks; without it they do not run. */
  security?: {
    resolver: TxtResolver & CnameResolver
    /** The names under a domain in certificate transparency logs; crt.sh by default. */
    subdomainHosts?: (domain: string) => Promise<string[] | null>
    readPage?: PageReader
    rdap: Rdap
    allowPrivate?: boolean
    fetchHeaders?: typeof fetchHeaders
    probeTls?: typeof probeTls
    /** Active checks (proved domains only): one exact GET, one TCP connect, the addresses of a host. */
    fetchExact?: ExactFetch
    probePort?: PortProbe
    resolveAll?: (host: string) => Promise<string[]>
    /** The addresses of the server Octadash runs on: its ports are not judged from inside. */
    ownAddresses?: () => Promise<Set<string>>
    /** Vulnerable dependencies: the code host's API and OSV.dev. */
    codeHost?: CodeHostApi
    osv?: Osv
  }
  /** The SEO checks read pages; without it they do not run. */
  seo?: { allowPrivate?: boolean; read?: ReadPage }
}

/** Hosts per product the active checks reach in one day. */
const ACTIVE_HOSTS = 20
/** Repositories per product read in one day, and advisories read per product. */
const REPOS_PER_PRODUCT = 20
const ADVISORIES_PER_PRODUCT = 500
/** A code host's list of repositories is read again after this long. */
const CODE_HOST_EVERY_MS = 23 * 60 * 60_000

/** What the worker asks a code host (GitHub, GitLab, Bitbucket): its repositories, their lockfiles, a file. */
export type CodeHostApi = Pick<CodeHostClient, 'repos' | 'lockfiles' | 'file'>

/** Products whose security checks run in one job, so a day spreads them. */
const SECURITY_BATCH = 10
/** Products whose SEO checks run in one job: each reads a few dozen pages. */
const SEO_BATCH = 5

/** The dedupe key of a product's fall in visits from search engines. */
export const organicKey = (projectId: string) => `seo:${projectId}:organic`

/** True when a week of visits from search is `organic` percent under the usual one, with enough to judge. */
export function organicDropped(week: number, usualWeek: number, params: Record<string, number>) {
  const least = params.visits ?? 50
  const fall = params.organic ?? 40
  return usualWeek >= least && week <= usualWeek * (1 - fall / 100)
}

/** The dedupe key of a domain about to expire: one emergency per product and domain. */
export const domainKey = (projectId: string, domain: string) =>
  `security:${projectId}:domain:${domain}`

/** A service not heard for this long is taken as removed: it no longer fires, and is forgotten after a week. */
export const SERVICE_GONE_MINUTES = 24 * 60
const SERVICE_FORGET_DAYS = 8
/** How long the normal of each service is reused before it is read again. */
const SERVICE_NORMAL_TTL_MS = 60 * 60_000

/** The dedupe key of a quiet service: one emergency per product and service. */
export const serviceKey = (projectId: string, service: string) =>
  `logs:${projectId}:${service}:silent`

/** The dedupe key of a free tier's stage in one period: "costs:free:<price>:<period start>:<stage>". */
export const freeTierKey = (priceId: string, periodFrom: string, stage: 'near' | 'over') =>
  `costs:free:${priceId}:${periodFrom}:${stage}`

/** The dedupe key of a product's budget stage in one month: "costs:budget:<product>:<month>:<stage>". */
export const budgetKey = (projectId: string, month: string, stage: 'near' | 'over') =>
  `costs:budget:${projectId}:${month}:${stage}`

const dayIn = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)

/** The incident a monitor opens when it goes down: a provider's outage is its own kind (a signal by default). */
export function incidentKindOf(kind: string) {
  return kind === 'heartbeat'
    ? 'heartbeat_missed'
    : kind === 'status'
      ? 'provider_down'
      : 'monitor_down'
}

/** Pings and routes gathered at the same time after monitors go down. */
const MAX_EVIDENCE_AT_ONCE = 4

export function createAlerts(deps: AlertsDeps) {
  let evidenceRunning = 0
  const now = deps.now ?? (() => new Date())
  const fetchFn = deps.fetch ?? fetch

  async function wake(at?: Date) {
    await deps.boss.send(ALERT_QUEUES.notify, null, at && at > now() ? { startAfter: at } : {})
  }

  /** A screen that misses an update catches up on its next load; never fail the job for it. */
  async function tell(orgIds: Iterable<string>, topic: LiveTopic) {
    if (!deps.live) return
    const live = deps.live
    await Promise.all(
      [...new Set(orgIds)].map((orgId) =>
        live.publish(orgId, topic).catch((err: unknown) => {
          deps.log.warn({ err: err instanceof Error ? err.message : err }, 'live update lost')
        }),
      ),
    )
  }

  /** Names of the other products that use a provider monitor, for its shared outage. */
  async function sharedWith(monitor: { id: string; org_id: string; project_id: string }) {
    try {
      const ids = (await monitorUsers(deps.db, monitor.org_id, [monitor.id])).get(monitor.id) ?? []
      const others = ids.filter((id) => id !== monitor.project_id)
      if (others.length === 0) return []
      const rows = await deps.db
        .selectFrom('project')
        .select('name')
        .where('org_id', '=', monitor.org_id)
        .where('id', 'in', others)
        .orderBy('name')
        .execute()
      return rows.map((r) => r.name)
    } catch (err) {
      deps.log.warn({ err, monitor: monitor.id }, 'provider users not read')
      return []
    }
  }

  /** The uptime scheduler calls this on every state change it saved. */
  async function onTransition(transition: Transition) {
    const { monitor, to, at, reason, ip } = transition
    const dedupeKey = `monitor:${monitor.id}:down`
    if (to === 'down') {
      const checked =
        monitor.kind === 'heartbeat' || monitor.kind === 'status' || !deps.diagnose
          ? null
          : await deps.diagnose(transition).catch((err: unknown) => {
              deps.log.warn({ err, monitor: monitor.id }, 'diagnosis failed')
              return null
            })
      // A provider's outage is shared: it names the other products that use it.
      const usedBy = monitor.kind === 'status' ? await sharedWith(monitor) : []
      const incident = await openIncident(deps.db, {
        orgId: monitor.org_id,
        projectId: monitor.project_id,
        monitorId: monitor.id,
        kind: incidentKindOf(monitor.kind),
        dedupeKey,
        data: {
          name: monitor.name,
          url: monitor.url,
          reason,
          ip: ip ?? null,
          status: transition.status ?? null,
          ...(checked ? { checked } : {}),
          ...(transition.places ? { places: transition.places } : {}),
          ...(usedBy.length > 0 ? { usedBy } : {}),
        },
        at,
      })
      if (incident) {
        await wake(incident.notify_after)
        await tell([monitor.org_id], 'incidents')
        // Only the address the check reached: a public one, already resolved.
        if (ip && monitor.kind !== 'heartbeat' && monitor.kind !== 'dns')
          void addEvidence(incident.id, monitor.org_id, ip)
      }
    } else if (to === 'up') {
      if (await resolveIncident(deps.db, dedupeKey, at)) {
        await wake()
        await tell([monitor.org_id], 'incidents')
      }
    }
    await tell([monitor.org_id], 'monitors')
  }

  /**
   * Pings and traces the address in the background, a few at a time: when
   * many products fall together the first ones tell the story, the rest skip.
   */
  async function addEvidence(incidentId: string, orgId: string, address: string) {
    if (!deps.evidence || evidenceRunning >= MAX_EVIDENCE_AT_ONCE) return
    evidenceRunning++
    try {
      const evidence = await deps.evidence(address)
      if (!evidence) return
      await mergeIncidentData(deps.db, incidentId, { evidence })
      await tell([orgId], 'incidents')
    } catch (err) {
      deps.log.warn({ err, incident: incidentId }, 'evidence not gathered')
    } finally {
      evidenceRunning--
    }
  }

  /**
   * The uptime scheduler calls this for each answer over a monitor's slow
   * line, and for the first one back under it (or that failed).
   */
  async function onSlow(event: SlowEvent) {
    const { monitor, at } = event
    const dedupeKey = `monitor:${monitor.id}:slow`
    if (event.slow) {
      const rule = await ruleFor(deps.db, monitor.org_id, monitor.project_id, 'monitor_slow')
      if (rule.level === 'off' || event.inARow < Math.max(1, rule.params.checks ?? 5)) return
      const incident = await openIncident(deps.db, {
        orgId: monitor.org_id,
        projectId: monitor.project_id,
        monitorId: monitor.id,
        kind: 'monitor_slow',
        dedupeKey,
        data: {
          name: monitor.name,
          url: monitor.url,
          ms: event.ms,
          threshold: monitor.slow_ms,
          checks: event.inARow,
        },
        at,
      })
      if (incident) {
        await wake(incident.notify_after)
        await tell([monitor.org_id], 'incidents')
      }
      return
    }
    // Down is its own emergency: "fast again" would be false, so it ends quietly.
    if (await resolveIncident(deps.db, dedupeKey, at, { silent: event.failed })) {
      if (!event.failed) await wake()
      await tell([monitor.org_id], 'incidents')
    }
  }

  /**
   * A DNS monitor's answer changed (seen twice in a row): the new answer is
   * kept, and a "DNS answer changed" notice goes out when its rule sends it.
   * The first answer of a monitor is only kept.
   */
  async function onDnsAnswer(event: DnsEvent) {
    const { monitor, at, before, after } = event
    await setDnsAnswer(deps.db, monitor.id, after)
    if (!before) return
    const rule = await ruleFor(deps.db, monitor.org_id, monitor.project_id, 'dns_changed')
    if (rule.level !== 'emergency') return
    const answer = createHash('sha256').update(after.join('\n')).digest('hex').slice(0, 16)
    const incident = await openIncident(deps.db, {
      orgId: monitor.org_id,
      projectId: monitor.project_id,
      monitorId: monitor.id,
      kind: 'dns_changed',
      dedupeKey: `monitor:${monitor.id}:dns:${answer}`,
      data: { name: monitor.name, url: monitor.url, dnsBefore: before, dnsAfter: after },
      at,
    })
    if (incident) await wake()
  }

  /**
   * A monitor that went down during a maintenance window opened no emergency,
   * and does not change state again when the window ends: open it now, once,
   * if it is still down.
   */
  async function afterMaintenance(at: Date) {
    const orgs: string[] = []
    for (const monitor of await takeEndedMaintenance(deps.db, at)) {
      const incident = await openIncident(deps.db, {
        orgId: monitor.org_id,
        projectId: monitor.project_id,
        monitorId: monitor.id,
        kind: incidentKindOf(monitor.kind),
        dedupeKey: `monitor:${monitor.id}:down`,
        data: {
          name: monitor.name,
          url: monitor.url,
          reason: 'still down when the maintenance ended',
          ip: null,
          status: null,
        },
        at,
      })
      if (incident) orgs.push(monitor.org_id)
    }
    return orgs
  }

  /** Sends every message that is due, one per channel and event. */
  async function notify() {
    const at = now()
    const changed = new Set(await closeStaleMonitorIncidents(deps.db, at))
    await syncOutages(deps.db, at).catch((err: unknown) => {
      deps.log.warn({ err }, 'outage log not synced')
    })
    for (const orgId of await afterMaintenance(at)) changed.add(orgId)
    await deps.db.transaction().execute(async (trx) => {
      const pending = await claimPendingIncidents(trx, at)
      if (pending.length === 0) return
      for (const incident of pending) changed.add(incident.org_id)
      const orgIds = [...new Set(pending.map((incident) => incident.org_id))]
      const channels = await listEnabledChannels(trx, orgIds)
      const deliveries = planDeliveries(pending, channels)
      await Promise.all(deliveries.map((delivery) => send(trx, delivery, at)))
      await sendPersonal(trx, pending, orgIds, at)
      // Marked even when a channel failed: retrying would repeat the message on
      // the channels that worked. The failure shows on the channel's settings.
      const opened = pending.filter((i) => !i.resolved_at).map((i) => i.id)
      const resolved = pending.filter((i) => i.resolved_at).map((i) => i.id)
      await markNotified(trx, opened, 'open', at)
      await markNotified(trx, resolved, 'resolve', at)
      await closeNotices(trx, opened, at)
      // Their escalation policy starts now: its first step runs right below.
      await startEscalation(
        trx,
        pending.filter((i) => !i.resolved_at),
        NOTICE_KINDS,
        at,
      )
    })
    for (const orgId of await escalate({
      db: deps.db,
      log: deps.log,
      panelUrl: deps.panelUrl,
      fetch: fetchFn,
      now,
      notifiers,
      configOf: (channel) => channelConfig(channel, deps.secret),
      sendTimeoutMs: SEND_TIMEOUT_MS,
      secret: deps.secret,
    }).catch((err: unknown) => {
      deps.log.error({ err }, 'escalation failed')
      return new Set<string>()
    })) {
      changed.add(orgId)
    }
    // After the commit, so a screen that reloads sees what changed.
    await tell(changed, 'incidents')
    await sendStatusMail({
      db: deps.db,
      secret: deps.secret,
      panelUrl: deps.panelUrl,
      log: deps.log,
      fetch: fetchFn,
    }).catch((err: unknown) => deps.log.error({ err }, 'status page e-mails failed'))
    await followChats(at).catch((err: unknown) => {
      deps.log.error({ err }, 'following chat messages failed')
    })
  }

  /** What each person chose to hear about, on their e-mail and their own channels. */
  async function sendPersonal(db: Db, pending: PendingIncident[], orgIds: string[], at: Date) {
    const topics = [...new Set(pending.map(personTopicOf))]
    const targets = Object.fromEntries(
      await Promise.all(
        topics.map(async (topic) => [topic, await personTargets(db, orgIds, topic)] as const),
      ),
    )
    const mailers = new Map()
    const providersDown = await providersDownOf(db, pending, 'open')
    await Promise.all(
      planPersonal(pending, targets).map(({ target, event, incidents }) =>
        sendToPerson(
          { db, secret: deps.secret, log: deps.log, fetch: fetchFn },
          target,
          (locale) => {
            const message = alertMessage(incidents, event, {
              now: at,
              locale,
              panelUrl: deps.panelUrl,
              providersDown,
            })
            // Written to one person: "I'm on it" is a link that acts as them.
            if (actionable(event, incidents)) {
              message.take = takeLine(locale, {
                panelUrl: deps.panelUrl,
                secret: deps.secret,
                orgId: target.orgId,
                userId: target.userId,
                incidentIds: incidents
                  .filter((incident) => !NOTICE_KINDS.includes(incident.kind as IncidentKind))
                  .map((incident) => incident.id),
                at,
              })
            }
            return message
          },
          {
            event,
            incidentIds: incidents.map((incident) => incident.id),
            actionable: actionable(event, incidents),
          },
          mailers,
        ).catch((err: unknown) => {
          deps.log.warn({ err, user: target.userId }, 'personal alert failed')
        }),
      ),
    )
  }

  async function send(db: Db, { channel, event, incidents }: Delivery, at: Date) {
    const integration = notifiers.get(channel.integration)
    const id = uuidv7(at.getTime())
    let error: string | null = null
    let chat: { ref: string; message: AlertMessage } | undefined
    try {
      if (!integration) throw new Error(`unknown integration ${channel.integration}`)
      const config = integration.config.parse(channelConfig(channel, deps.secret))
      const message = alertMessage(incidents, event, {
        now: at,
        locale: alertLocale(channel.locale),
        panelUrl: deps.panelUrl,
        providersDown: await providersDownOf(db, incidents, event),
      })
      // An emergency that opened can be taken or closed from the message:
      // its buttons name this message, which records the emergencies it is about.
      if (message.buttons && actionable(event, incidents)) message.buttons.ref = id
      const sent = await integration.send(message, config, {
        fetch: fetchFn,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
      // The chat's own id for it: the message then follows its emergency.
      if (typeof sent === 'string' && message.buttons?.ref) chat = { ref: sent, message }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      deps.log.warn({ channel: channel.id, error }, 'alert not delivered')
    }
    await recordNotification(db, {
      id,
      orgId: channel.org_id,
      channelId: channel.id,
      incidentIds: incidents.map((incident) => incident.id),
      event,
      ok: error === null,
      error,
      chat,
    })
  }

  /**
   * Brings chat messages with buttons up to date when their emergency was
   * taken or closed anywhere else (the panel, an AI app, the API, another
   * chat): "Ana is on it", "Ana marked it resolved", buttons that no longer
   * apply removed. Looks only at the last 7 days of such messages.
   */
  async function followChats(at: Date) {
    const rows = await openChatMessages(deps.db, new Date(at.getTime() - 7 * 86_400_000))
    for (const row of rows) {
      const buttons = chatButtons[row.integration]
      try {
        const state = await chatStateOf(deps.db, row.incident_ids)
        if (state.key === row.chat_state) continue
        const shown = chatLine(state, alertLocale(row.locale))
        if (!buttons?.edit || !row.enabled || !row.chat_ref || !shown) {
          await setChatState(deps.db, row.id, state)
          continue
        }
        const sent = row.chat_message as AlertMessage & { occurredAt: string | Date }
        const message = { ...sent, occurredAt: new Date(sent.occurredAt) }
        const config = notifiers.get(row.integration)?.config.parse(channelConfig(row, deps.secret))
        await buttons.edit(row.chat_ref, message, shown, config as never, {
          fetch: fetchFn,
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        })
        await setChatState(deps.db, row.id, state)
      } catch (err) {
        deps.log.warn({ notification: row.id, err }, 'chat message not updated')
        // A message the chat will not edit (deleted, bot removed) stops here;
        // a timeout, a rate limit or the chat down is tried again next minute.
        if (!chatMayRecover(err)) await stopChatMessage(deps.db, row.id)
      }
    }
  }

  /** Opens an incident for each certificate inside its rule's window, and closes renewed ones. */
  async function checkCerts() {
    const monitors = (await listActiveMonitors(deps.db)).filter(
      (monitor) => monitor.kind !== 'heartbeat' && monitor.url?.startsWith('https:'),
    )
    if (monitors.length === 0) return
    const days = await latestCertDays(
      deps.clickhouse,
      monitors.map((monitor) => monitor.id),
    )
    const open = new Set(
      (await listOpenIncidentKeys(deps.db, 'cert_expiring')).map((row) => row.dedupe_key),
    )
    const at = now()
    const changed = new Set<string>()
    for (const monitor of monitors) {
      const left = days.get(monitor.id)
      if (left === undefined) continue
      const key = `monitor:${monitor.id}:cert`
      const rule = await ruleFor(deps.db, monitor.org_id, monitor.project_id, 'cert_expiring')
      const limit = rule.params.days ?? 7
      if (left <= limit && !open.has(key)) {
        if (await openCert(monitor, key, left, at)) changed.add(monitor.org_id)
      } else if (left > limit && open.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(monitor.org_id)
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  function openCert(monitor: ActiveMonitor, dedupeKey: string, days: number, at: Date) {
    return openIncident(deps.db, {
      orgId: monitor.org_id,
      projectId: monitor.project_id,
      monitorId: monitor.id,
      kind: 'cert_expiring',
      dedupeKey,
      data: { name: monitor.name, url: monitor.url, days },
      at,
    })
  }

  /**
   * The subdomains of a product's domains: read from certificate transparency
   * once a day per domain, given to the product a monitor watches them for,
   * then each checked for a CNAME to a resource that no longer exists. A name
   * that showed up after its domain's first read and nobody assigned is a
   * "new subdomain" finding until someone assigns it or sets it aside.
   */
  async function subdomainRuns(
    product: { id: string; org_id: string },
    mine: ActiveMonitor[],
    domains: string[],
    verdicts: Map<string, Promise<OrphanVerdict>>,
  ): Promise<{
    runs: CheckRun[]
    assets: string[]
    names: { host: string; projectId: string | null; ignored: boolean }[]
  }> {
    const security = deps.security
    if (!security) return { runs: [], assets: [], names: [] }
    const at = now()
    await setProjectDomains(deps.db, product.org_id, product.id, domains)
    for (const domain of domains) {
      if (!(await subdomainScanDue(deps.db, product.org_id, domain, at))) continue
      const hosts = await (security.subdomainHosts ?? crtShHosts)(domain)
      if (hosts) await recordSubdomainScan(deps.db, { orgId: product.org_id, domain, hosts, at })
    }
    await assignMonitoredSubdomains(
      deps.db,
      product.org_id,
      mine.map((m) => ({ host: new URL(m.url as string).hostname, projectId: product.id })),
    )
    const names = await listSubdomains(deps.db, product.org_id, [product.id])
    const readPage =
      security.readPage ?? createPageReader({ allowPrivate: security.allowPrivate, fetch: fetchFn })
    const results = await inBatches(names, 8, async (name) => {
      let verdict = verdicts.get(name.host)
      if (!verdict) {
        verdict = orphanVerdict(name.host, security.resolver, readPage).catch(() => ({
          ran: false,
          orphan: null,
        }))
        verdicts.set(name.host, verdict)
      }
      return subdomainFindings(name.host, {
        verdict: await verdict,
        unassignedNew: name.projectId === null && !name.ignored && name.isNew,
      })
    })
    return { runs: results, assets: names.map((n) => n.host), names }
  }

  /**
   * The active checks of a product, only on hosts under domains the
   * organization proved are its own: files that should not be public on each
   * address, public source maps on each page, and database ports on each
   * server. A server that is the one Octadash runs on is not judged: from
   * inside, a firewall in front of it does not apply.
   */
  async function activeRuns(
    product: { id: string; org_id: string },
    mine: ActiveMonitor[],
    subdomains: { host: string; projectId: string | null; ignored: boolean }[],
  ): Promise<{ runs: CheckRun[]; assets: string[] }> {
    const security = deps.security
    if (!security) return { runs: [], assets: [] }
    const proved = new Map<string, boolean>()
    const isProved = async (host: string) => {
      const domain = registeredDomain(host)
      if (!domain) return false
      let ok = proved.get(domain)
      if (ok === undefined) {
        ok = await isDomainProved(deps.db, product.org_id, domain)
        proved.set(domain, ok)
      }
      return ok
    }
    /** Origin to the monitor it came from (null for a subdomain nobody monitors). */
    const origins = new Map<string, ActiveMonitor | null>()
    const pages: { url: string; monitor: ActiveMonitor }[] = []
    for (const monitor of mine) {
      const url = new URL(monitor.url as string)
      if (!(await isProved(url.hostname))) continue
      if (!origins.has(url.origin) && origins.size < ACTIVE_HOSTS) origins.set(url.origin, monitor)
      if (monitor.kind === 'site') pages.push({ url: url.href, monitor })
    }
    for (const name of subdomains) {
      if (origins.size >= ACTIVE_HOSTS) break
      if (name.projectId !== product.id || name.ignored) continue
      const origin = `https://${name.host}`
      if (!origins.has(origin) && (await isProved(name.host))) origins.set(origin, null)
    }
    if (origins.size === 0) return { runs: [], assets: [] }
    const exact: ExactFetch =
      security.fetchExact ??
      ((url) => fetchExact(url, { allowPrivate: security.allowPrivate, fetch: fetchFn }))
    const readPage =
      security.readPage ?? createPageReader({ allowPrivate: security.allowPrivate, fetch: fetchFn })
    const runs: CheckRun[] = []
    const assets: string[] = []
    for (const [origin, monitor] of origins) {
      assets.push(origin)
      runs.push(await exposedFileFindings(origin, exact, monitor?.id ?? null))
    }
    for (const page of pages.slice(0, ACTIVE_HOSTS)) {
      runs.push(
        await sourceMapFindings(
          page.url,
          exact,
          async (url) => {
            const answer = await readPage(url)
            return answer && answer.status === 200 ? answer.body : null
          },
          page.monitor.id,
        ),
      )
    }
    const own = await (security.ownAddresses?.() ?? Promise.resolve(new Set<string>()))
    const resolveAll =
      security.resolveAll ??
      ((host: string) =>
        lookup(host, { all: true, verbatim: true }).then((list) => list.map((e) => e.address)))
    const probe = security.probePort ?? probePort
    /** One look per server and run, however many hosts point to it. */
    const servers = new Set<string>()
    for (const [origin, monitor] of origins) {
      const host = new URL(origin).hostname
      for (const port of Object.keys(DATABASE_PORTS)) assets.push(`${host}:${port}`)
      const ips = await resolveAll(host).catch(() => [] as string[])
      for (const ip of ips) {
        if (servers.has(ip) || own.has(ip)) continue
        if (!security.allowPrivate && isPrivateAddress(ip)) continue
        servers.add(ip)
        runs.push(await portFindings(host, ip, probe, monitor?.id ?? null))
      }
    }
    return { runs, assets }
  }

  /**
   * Vulnerable dependencies of a product: each repository a person gave it,
   * its lockfiles read from the default branch and their exact versions
   * asked of OSV.dev. A repository that could not be read keeps its findings
   * as they were; one read cleanly resolves the packages no longer found.
   */
  async function dependencyRuns(
    product: { id: string; org_id: string },
    osv: Osv,
  ): Promise<{ runs: CheckRun[]; assets: string[] }> {
    const security = deps.security
    if (!security) return { runs: [], assets: [] }
    const repos = (await productCodeRepos(deps.db, product.id)).slice(0, REPOS_PER_PRODUCT)
    const before = await deps.db
      .selectFrom('security_finding')
      .select('asset')
      .where('project_id', '=', product.id)
      .where('check', '=', 'vulnerable_dependency')
      .execute()
    if (repos.length === 0) return { runs: [], assets: [] }
    const api = security.codeHost ?? codeHostClient(fetchFn)
    const runs: CheckRun[] = []
    const assets: string[] = []
    let advisoriesLeft = ADVISORIES_PER_PRODUCT
    for (const repo of repos) {
      const prefix = `${repo.full_name}: `
      const previous = before.map((f) => f.asset).filter((a) => a.startsWith(prefix))
      assets.push(...previous)
      if (repo.status === 'failing') continue
      const at = now()
      const where = { fullName: repo.full_name, defaultBranch: repo.default_branch }
      try {
        const auth = hostAuth(repo, deps.secret)
        const paths = await api.lockfiles(auth, where)
        const pinned: Pinned[] = []
        for (const path of paths) {
          const text = await api.file(auth, where, path)
          try {
            pinned.push(...parseLockfile(path, text))
          } catch {
            // A lockfile that does not parse pins nothing; the others still count.
          }
        }
        const packages = uniquePinned(pinned)
        const ids = packages.length > 0 ? await osv.query(packages) : []
        const wanted = [...new Set(ids.flat())].slice(0, Math.max(advisoriesLeft, 0))
        advisoriesLeft -= wanted.length
        const advisories = new Map<string, Advisory>()
        for (const found of await Promise.all(wanted.map((id) => osv.advisory(id))))
          if (found) advisories.set(found.id, found)
        const run = dependencyFindings(repo.full_name, packages, ids, advisories)
        // Read cleanly: what was found before and is gone now is resolved.
        for (const asset of previous) run.ran.push({ check: 'vulnerable_dependency', asset })
        runs.push(run)
        assets.push(...run.found.map((f) => f.asset))
        await recordRepoScan(deps.db, repo.id, { lockfiles: paths, packages: packages.length }, at)
      } catch (err) {
        await recordRepoScan(
          deps.db,
          repo.id,
          { error: err instanceof Error ? err.message : String(err) },
          at,
        )
      }
    }
    return { runs, assets }
  }

  /** Each code host's repositories, read again once a day; a refused token marks it failing. */
  async function syncCodeHosts(at: Date) {
    const security = deps.security
    if (!security) return
    const api = security.codeHost ?? codeHostClient(fetchFn)
    for (const host of await codeHostsDue(deps.db, at, CODE_HOST_EVERY_MS)) {
      try {
        const repos = await api.repos(hostAuth(host, deps.secret))
        await syncCodeRepos(deps.db, { id: host.id, orgId: host.org_id }, repos, at)
      } catch (err) {
        await markCodeHostFailing(
          deps.db,
          host.id,
          err instanceof Error ? err.message : String(err),
          at,
        )
      }
    }
  }

  /**
   * The security checks of the products due (each once a day): the headers
   * and cookies of each site and API, the email DNS of each domain and when
   * its registration expires. Findings go to Security; a domain about to
   * expire is also an emergency (rule `domain_expiring`).
   */
  async function checkSecurity() {
    const security = deps.security
    if (!security) return
    const at = now()
    // Domains being proved: their TXT record, every 10 minutes while pending.
    // A resolver that answers no TXT at all never undoes a proof.
    const proofs = await domainProofsDue(deps.db, at, 50)
    const txtAnswers = proofs.length > 0 ? await resolverAnswersTxt(security.resolver) : true
    for (const proof of proofs) {
      const found = await lookForProof(
        security.resolver,
        proof.domain,
        `${PROOF_PREFIX}${proof.token}`,
      )
      await recordDomainProofCheck(
        deps.db,
        proof.org_id,
        proof.domain,
        found === false && !txtAnswers ? null : found,
        at,
      )
    }
    await syncCodeHosts(at)
    const osv = security.osv ?? createOsv(fetchFn)
    const due = await productsDueForSecurity(deps.db, at, SECURITY_BATCH)
    if (due.length === 0) return
    const ids = new Set(due.map((p) => p.id))
    const monitors = (await listActiveMonitors(deps.db)).filter(
      (m) =>
        ids.has(m.project_id) &&
        (m.kind === 'site' || m.kind === 'health') &&
        /^https?:\/\//i.test(m.url ?? ''),
    )
    const openDomains = await listOpenIncidentKeys(deps.db, 'domain_expiring')
    const txtWorks = await resolverAnswersTxt(security.resolver)
    if (!txtWorks) deps.log.warn('DNS answers no TXT records: SPF and DMARC are not checked')
    const changed = new Set<string>()
    /** One orphan check per name and run, however many products share its domain. */
    const verdicts = new Map<string, Promise<OrphanVerdict>>()
    for (const product of due) {
      // One product failing (deleted during the run, a lookup that throws) leaves the others checked.
      try {
        const mine = monitors.filter((m) => m.project_id === product.id)
        const runs: CheckRun[] = []
        const domains = new Map<string, ActiveMonitor>()
        for (const monitor of mine) {
          const url = monitor.url as string
          const domain = registeredDomain(new URL(url).hostname)
          if (domain && !domains.has(domain)) domains.set(domain, monitor)
          try {
            const answer = await (security.fetchHeaders ?? fetchHeaders)(url, {
              allowPrivate: security.allowPrivate,
              fetch: fetchFn,
            })
            runs.push(
              headerFindings(
                monitor.kind as 'site' | 'health',
                answer.url,
                answer.headers,
                url,
                monitor.id,
              ),
            )
          } catch {
            // Down or unreachable: the uptime check says so; nothing is judged today.
          }
        }
        const servers = new Map<string, { url: URL; monitor: ActiveMonitor }>()
        for (const monitor of mine) {
          const url = new URL(monitor.url as string)
          if (url.protocol !== 'https:') continue
          const asset = tlsAsset(url)
          if (!servers.has(asset)) servers.set(asset, { url, monitor })
        }
        for (const [asset, { url, monitor }] of servers) {
          const report = await (security.probeTls ?? probeTls)(
            url.hostname,
            Number(url.port || 443),
            { allowPrivate: security.allowPrivate },
          )
          // Not reached over TLS today: the uptime check says why; nothing is judged.
          if (report) runs.push(tlsFindings(report, asset, monitor.id))
        }
        const hosts = await subdomainRuns(product, mine, [...domains.keys()], verdicts)
        runs.push(...hosts.runs)
        const active = await activeRuns(product, mine, hosts.names)
        runs.push(...active.runs)
        const dependencies = await dependencyRuns(product, osv)
        runs.push(...dependencies.runs)
        const expiries = new Map<string, number>()
        for (const [domain, monitor] of domains) {
          if (txtWorks) runs.push(await emailFindings(security.resolver, domain, monitor.id))
          const expiresAt = await security.rdap.expiry(domain)
          if (expiresAt) {
            const run = expiryFinding(domain, expiresAt, at, monitor.id)
            runs.push(run)
            expiries.set(domain, Math.floor((expiresAt.getTime() - at.getTime()) / 86_400_000))
          }
        }
        const fresh = await recordFindings(deps.db, {
          orgId: product.org_id,
          projectId: product.id,
          at,
          assets: [
            ...new Set([
              ...mine.map((m) => m.url as string),
              ...domains.keys(),
              ...servers.keys(),
              ...hosts.assets,
              ...active.assets,
              ...dependencies.assets,
            ]),
          ],
          ran: runs.flatMap((r) => r.ran),
          found: runs.flatMap((r) => r.found),
        })
        await markSecurityRun(deps.db, product.id, at)
        if (
          await syncSecurityIncidents(deps.db, {
            orgId: product.org_id,
            projectId: product.id,
            at,
            fresh,
          })
        )
          changed.add(product.org_id)

        const rule = await ruleFor(deps.db, product.org_id, product.id, 'domain_expiring')
        const limit = rule.params.days ?? 14
        const open = new Set(
          openDomains.filter((row) => row.project_id === product.id).map((row) => row.dedupe_key),
        )
        for (const [domain, days] of expiries) {
          const key = domainKey(product.id, domain)
          const monitor = domains.get(domain)
          if (days <= limit && !open.has(key)) {
            const opened = await openIncident(deps.db, {
              orgId: product.org_id,
              projectId: product.id,
              monitorId: monitor?.id ?? null,
              kind: 'domain_expiring',
              dedupeKey: key,
              data: { name: domain, domain, days },
              at,
            })
            if (opened) changed.add(product.org_id)
          } else if (days > limit && open.has(key)) {
            if (await resolveIncident(deps.db, key, at)) changed.add(product.org_id)
          }
          open.delete(key)
        }
        // A domain the product no longer watches cannot expire on it.
        for (const key of open) {
          const domain = key.slice(key.lastIndexOf(':domain:') + ':domain:'.length)
          if (!domains.has(domain) && (await resolveIncident(deps.db, key, at)))
            changed.add(product.org_id)
        }
      } catch (err) {
        deps.log.warn({ err, projectId: product.id }, 'security check of a product failed')
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * The SEO checks of the products due (each once a day): what each page
   * monitor's page, its site's robots.txt and sitemap tell search engines
   * (findings in SEO, `seo_blocked` for a site meant to be found that is
   * hidden), and whether visits from search fell (`organic_dropped`), naming
   * the SEO findings still open, which may be related.
   */
  async function checkSeo() {
    const seo = deps.seo
    if (!seo) return
    const at = now()
    const due = await productsDueForSecurity(deps.db, at, SEO_BATCH, 'seo')
    if (due.length === 0) return
    const ids = new Set(due.map((p) => p.id))
    const monitors = (await listActiveMonitors(deps.db)).filter(
      (m) => ids.has(m.project_id) && m.kind === 'site' && /^https?:\/\//i.test(m.url ?? ''),
    )
    const read = seo.read ?? pageReader({ allowPrivate: seo.allowPrivate, fetch: fetchFn })
    const origins = new Map<string, Promise<OriginRead>>()
    const changed = new Set<string>()
    const visits = new Map(
      (
        await Promise.all(
          [...new Set(due.map((p) => p.org_id))].map((orgId) =>
            searchVisits(
              deps.clickhouse,
              orgId,
              due.filter((p) => p.org_id === orgId).map((p) => p.id),
              at,
            ).catch(() => []),
          ),
        )
      )
        .flat()
        .map((row) => [row.projectId, row]),
    )
    for (const product of due) {
      const mine = monitors.filter((m) => m.project_id === product.id)
      const runs = []
      for (const monitor of mine) {
        const site = await readSite({ id: monitor.id, url: monitor.url as string }, origins, read)
        runs.push(seoFindings(site))
      }
      const fresh = await recordFindings(
        deps.db,
        {
          orgId: product.org_id,
          projectId: product.id,
          at,
          assets: mine.map((m) => m.url as string),
          ran: runs.flatMap((r) => r.ran),
          found: runs.flatMap((r) => r.found),
        },
        'seo',
      )
      await markSecurityRun(deps.db, product.id, at, 'seo')
      if (
        await syncSeoIncident(deps.db, {
          orgId: product.org_id,
          projectId: product.id,
          at,
          fresh,
        })
      )
        changed.add(product.org_id)

      const count = visits.get(product.id)
      if (!count) continue
      const rule = await ruleFor(deps.db, product.org_id, product.id, 'organic_dropped')
      const key = organicKey(product.id)
      const fell = rule.level !== 'off' && organicDropped(count.week, count.usualWeek, rule.params)
      if (fell) {
        const open = (
          await listFindings(deps.db, product.org_id, [product.id], ['open', 'reopened'], 'seo')
        ).filter((f) => f.severity === 'critical' || f.severity === 'high')
        const opened = await openIncident(deps.db, {
          orgId: product.org_id,
          projectId: product.id,
          kind: 'organic_dropped',
          dedupeKey: key,
          // count, expected and percent: the words every drop signal uses.
          data: {
            count: count.week,
            expected: Math.round(count.usualWeek),
            percent: Math.round((1 - count.week / count.usualWeek) * 100),
            findings: open.map((f) => ({ check: f.check, asset: f.asset })),
          },
          at,
        })
        if (opened) changed.add(product.org_id)
      } else if (await resolveIncident(deps.db, key, at)) changed.add(product.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * The production deploy of a product that went live in the hour before a
   * moment, for an emergency to name: it may be related, never "the cause".
   */
  async function lastDeployBefore(orgId: string, projectId: string, at: Date) {
    const found = await listDeploys(deps.db, {
      orgId,
      projectIds: [projectId],
      from: new Date(at.getTime() - 60 * 60_000),
      to: at,
      statuses: ['finished'],
      limit: 10,
    }).catch(() => [])
    const d = found.find((row) => isProductionEnvironment(row.environment))
    return d
      ? {
          id: d.id,
          name: d.name,
          source: d.source,
          version: d.version,
          commit: d.commit,
          link: d.url,
          live: deployAt(d).toISOString(),
        }
      : null
  }

  /**
   * Opens an Error spike for each product whose errors in the last 15 minutes
   * reach its rule, and closes the ones back under it. Only products with a
   * recent error, or an open spike, are read.
   */
  async function checkErrorSpikes() {
    const at = now()
    const windowMs = SPIKE_WINDOW_MINUTES * 60_000
    const open = await listOpenIncidentKeys(deps.db, 'error_spike')
    const recent = await recentErrorProducts(deps.db, new Date(at.getTime() - windowMs))
    const products = new Map(recent.map((p) => [p.projectId, p]))
    for (const row of open) {
      products.set(row.project_id, { orgId: row.org_id, projectId: row.project_id })
    }
    if (products.size === 0) return
    const list = [...products.values()]
    const skip = await ignoredIssueIds(
      deps.db,
      list.map((p) => p.projectId),
    )
    const rates = await errorRates(deps.clickhouse, list, at, SPIKE_WINDOW_MINUTES, skip)
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const changed = new Set<string>()
    for (const rate of rates) {
      const key = `errors:${rate.projectId}:spike`
      const rule = await ruleFor(deps.db, rate.orgId, rate.projectId, 'error_spike')
      const spike = rule.level !== 'off' && isSpike(rate.count, rate.normal, rule.params)
      if (spike && !openKeys.has(key)) {
        const heads = await issueHeads(
          deps.db,
          rate.top.map((t) => t.issueId),
        )
        const deploy = await lastDeployBefore(rate.orgId, rate.projectId, at)
        const incident = await openIncident(deps.db, {
          orgId: rate.orgId,
          projectId: rate.projectId,
          kind: 'error_spike',
          dedupeKey: key,
          data: {
            ...(deploy ? { deploy } : {}),
            count: rate.count,
            normal: Math.round(rate.normal * 10) / 10,
            minutes: SPIKE_WINDOW_MINUTES,
            issues: rate.top.map((t) => {
              const head = heads.find((h) => h.id === t.issueId)
              return {
                id: t.issueId,
                count: t.count,
                type: head?.type ?? '',
                value: head?.value ?? '',
                culprit: head?.culprit ?? '',
              }
            }),
          },
          at,
        })
        if (incident) changed.add(rate.orgId)
      } else if (!spike && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(rate.orgId)
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * "Deploy brought errors": each production deploy, once its watch window
   * is over, has its errors after compared with the same minutes before. Only
   * the last deploy of a product in a window is judged, so two quick deploys
   * are not both blamed. The signal names the deploy and the issues first
   * seen after it, and says the deploy may have brought them.
   */
  async function checkDeployErrors() {
    const at = now()
    const defaultMinutes = 30
    // The widest watch a rule allows (1440 min), read once; each deploy then uses its own rule.
    const widest = 24 * 60 * 60_000
    const deploys = (
      await listDeploys(deps.db, {
        orgId: null,
        projectIds: null,
        from: new Date(at.getTime() - widest - DEPLOY_LOOK_GRACE_MS),
        to: at,
        statuses: ['finished'],
        limit: 1000,
      })
    ).filter((d) => isProductionEnvironment(d.environment))
    const changed = new Set<string>()
    for (const d of deploys) {
      const rule = await ruleFor(deps.db, d.orgId, d.projectId, 'deploy_errors')
      if (rule.level === 'off') continue
      const windowMs = (rule.params.watch ?? defaultMinutes) * 60_000
      const live = deployAt(d)
      const end = live.getTime() + windowMs
      // Its window is over, and not long ago.
      if (end > at.getTime() || end < at.getTime() - DEPLOY_LOOK_GRACE_MS) continue
      // A later deploy of the product inside the window: that one is judged instead.
      if (
        deploys.some(
          (o) =>
            o.projectId === d.projectId &&
            o.id !== d.id &&
            deployAt(o).getTime() > live.getTime() &&
            deployAt(o).getTime() < end,
        )
      )
        continue
      const key = `deploy:${d.id}:errors`
      if (await incidentKeyUsed(deps.db, key)) continue
      const scope = { orgId: d.orgId, projectIds: [d.projectId] }
      const [before, after] = await Promise.all([
        errorTotals(deps.clickhouse, {
          ...scope,
          from: new Date(live.getTime() - windowMs),
          to: live,
        }),
        errorTotals(deps.clickhouse, { ...scope, from: live, to: new Date(end) }),
      ])
      if (!broughtErrors(before.events, after.events, rule.params)) continue
      const fresh = await issuesFirstSeen(deps.db, d.projectId, live, new Date(end), 3)
      const incident = await openIncident(deps.db, {
        orgId: d.orgId,
        projectId: d.projectId,
        kind: 'deploy_errors',
        dedupeKey: key,
        data: {
          deploy: d.id,
          name: d.name,
          source: d.source,
          version: d.version,
          commit: d.commit,
          message: d.message.slice(0, 300),
          author: d.author,
          link: d.url,
          live: live.toISOString(),
          minutes: windowMs / 60_000,
          before: before.events,
          after: after.events,
          newIssues: fresh.count,
          issues: fresh.issues.map((i) => ({
            id: i.id,
            type: i.type.slice(0, 200),
            value: i.value.slice(0, 300),
            culprit: i.culprit.slice(0, 200),
          })),
        },
        at,
      })
      if (incident) changed.add(d.orgId)
    }

    // What ended: errors back under the rule, a later deploy, or a day.
    for (const open of await listOpenIncidentData(deps.db, 'deploy_errors')) {
      const data = (open.data ?? {}) as { live?: string; before?: number; minutes?: number }
      const live = data.live ? new Date(data.live) : open.started_at
      const windowMs = (data.minutes ?? defaultMinutes) * 60_000
      const rule = await ruleFor(deps.db, open.org_id, open.project_id, 'deploy_errors')
      const later = await listDeploys(deps.db, {
        orgId: open.org_id,
        projectIds: [open.project_id],
        from: new Date(live.getTime() + 1),
        to: at,
        statuses: ['finished'],
        limit: 5,
      })
      let over = at.getTime() - open.started_at.getTime() > DEPLOY_SIGNAL_MAX_MS
      over ||= later.some((d) => isProductionEnvironment(d.environment))
      if (!over) {
        const recent = await errorTotals(deps.clickhouse, {
          orgId: open.org_id,
          projectIds: [open.project_id],
          from: new Date(at.getTime() - windowMs),
          to: at,
        })
        over = !broughtErrors(data.before ?? 0, recent.events, rule.params)
      }
      if (over && (await resolveIncident(deps.db, open.dedupe_key, at))) changed.add(open.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /** What a deploy said about itself, for a diagnosis to name it. */
  function deployData(d: Awaited<ReturnType<typeof listDeploys>>[number]) {
    return {
      deploy: d.id,
      name: d.name,
      source: d.source,
      version: d.version,
      commit: d.commit,
      message: d.message.slice(0, 300),
      author: d.author,
      link: d.url,
      live: deployAt(d).toISOString(),
    }
  }

  /**
   * "Deploy and fewer sign-ups": each production deploy, once its `after` hours
   * are over, has its sign-ups in them compared with the same hours of the 7 days
   * before. Like "Deploy brought errors", only the last deploy of a product in
   * the window is judged, and the text says the deploy may have broken
   * sign-up, never that it did.
   */
  async function checkDeploySignups() {
    const at = now()
    const deploys = (
      await listDeploys(deps.db, {
        orgId: null,
        projectIds: null,
        from: new Date(at.getTime() - DEPLOY_SIGNAL_MAX_MS - DEPLOY_LOOK_GRACE_MS),
        to: at,
        statuses: ['finished'],
        limit: 1000,
      })
    ).filter((d) => isProductionEnvironment(d.environment))
    const changed = new Set<string>()
    const signups = deploys.length > 0 ? await listSignupEvents(deps.db, null) : null
    for (const d of deploys) {
      if (!signups) break
      const rule = await ruleFor(deps.db, d.orgId, d.projectId, 'deploy_signups')
      if (rule.level === 'off') continue
      const windowMs = signupHours(rule.params) * 3_600_000
      const live = deployAt(d)
      const end = live.getTime() + windowMs
      if (end > at.getTime() || end < at.getTime() - DEPLOY_LOOK_GRACE_MS) continue
      if (
        deploys.some(
          (o) =>
            o.projectId === d.projectId &&
            o.id !== d.id &&
            deployAt(o).getTime() > live.getTime() &&
            deployAt(o).getTime() < end,
        )
      )
        continue
      const key = `deploy:${d.id}:signups`
      if (await incidentKeyUsed(deps.db, key)) continue
      const around = await signupsAround(
        deps.clickhouse,
        { orgId: d.orgId, projectId: d.projectId },
        { from: live, to: new Date(end) },
        signups,
      )
      const judged = signupsFell(around, rule.params)
      if (!judged.fell) continue
      const incident = await openIncident(deps.db, {
        orgId: d.orgId,
        projectId: d.projectId,
        kind: 'deploy_signups',
        dedupeKey: key,
        data: {
          ...deployData(d),
          hours: windowMs / 3_600_000,
          count: around.now,
          expected: Math.round(judged.expected * 10) / 10,
          percent: judged.percent,
        },
        at,
      })
      if (incident) changed.add(d.orgId)
    }

    // What ended: sign-ups back within the rule, a later deploy, or a day.
    for (const open of await listOpenIncidentData(deps.db, 'deploy_signups')) {
      const data = (open.data ?? {}) as { live?: string; hours?: number }
      const live = data.live ? new Date(data.live) : open.started_at
      const windowMs = (data.hours ?? 2) * 3_600_000
      const rule = await ruleFor(deps.db, open.org_id, open.project_id, 'deploy_signups')
      const later = await listDeploys(deps.db, {
        orgId: open.org_id,
        projectIds: [open.project_id],
        from: new Date(live.getTime() + 1),
        to: at,
        statuses: ['finished'],
        limit: 5,
      })
      let over = at.getTime() - open.started_at.getTime() > DEPLOY_SIGNAL_MAX_MS
      over ||= later.some((d) => isProductionEnvironment(d.environment))
      if (!over) {
        const recent = await signupsAround(
          deps.clickhouse,
          { orgId: open.org_id, projectId: open.project_id },
          { from: new Date(at.getTime() - windowMs), to: at },
          await listSignupEvents(deps.db, open.org_id, [open.project_id]),
        )
        over = !signupsFell(recent, rule.params).fell
      }
      if (over && (await resolveIncident(deps.db, open.dedupe_key, at))) changed.add(open.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * "Deploy and a new security finding": critical and high findings first
   * seen within a day after a production deploy of their product went live,
   * on a product whose checks ran before it (its oldest site or health monitor
   * is older than the deploy by a day), so a product's first check does not
   * blame a deploy. One signal per deploy, naming its findings; it ends when
   * none of them is still open.
   */
  async function checkDeploySecurity() {
    const at = now()
    const findings = await newSevereFindings(
      deps.db,
      new Date(at.getTime() - 2 * DEPLOY_SIGNAL_MAX_MS),
    )
    const changed = new Set<string>()
    const byDeploy = new Map<
      string,
      { deploy: Awaited<ReturnType<typeof listDeploys>>[number]; found: typeof findings }
    >()
    for (const f of findings) {
      const deploys = (
        await listDeploys(deps.db, {
          orgId: f.orgId,
          projectIds: [f.projectId],
          from: new Date(f.firstSeenAt.getTime() - DEPLOY_SIGNAL_MAX_MS),
          to: f.firstSeenAt,
          statuses: ['finished'],
          limit: 20,
        })
      ).filter(
        (d) =>
          isProductionEnvironment(d.environment) &&
          deployAt(d).getTime() < f.firstSeenAt.getTime() &&
          f.checkedSince !== null &&
          f.checkedSince.getTime() <= deployAt(d).getTime() - DEPLOY_SIGNAL_MAX_MS,
      )
      // The newest deploy before it: the one that may have exposed it.
      const d = deploys.sort((a, b) => deployAt(b).getTime() - deployAt(a).getTime())[0]
      if (!d) continue
      const entry = byDeploy.get(d.id) ?? { deploy: d, found: [] }
      entry.found.push(f)
      byDeploy.set(d.id, entry)
    }
    for (const { deploy: d, found } of byDeploy.values()) {
      const rule = await ruleFor(deps.db, d.orgId, d.projectId, 'deploy_security')
      if (rule.level === 'off') continue
      const key = `deploy:${d.id}:security`
      if (await incidentKeyUsed(deps.db, key)) continue
      const incident = await openIncident(deps.db, {
        orgId: d.orgId,
        projectId: d.projectId,
        kind: 'deploy_security',
        dedupeKey: key,
        data: {
          ...deployData(d),
          count: found.length,
          critical: found.filter((f) => f.severity === 'critical').length,
          findingIds: found.map((f) => f.id),
          findings: found.slice(0, 5).map((f) => ({
            check: f.check,
            asset: f.asset.slice(0, 300),
            severity: f.severity,
          })),
        },
        at,
      })
      if (incident) changed.add(d.orgId)
    }
    for (const open of await listOpenIncidentData(deps.db, 'deploy_security')) {
      const ids = ((open.data ?? {}) as { findingIds?: string[] }).findingIds ?? []
      if (
        (await countOpenFindings(deps.db, ids)) === 0 &&
        (await resolveIncident(deps.db, open.dedupe_key, at))
      )
        changed.add(open.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * "Visits but no sign-ups": no sign-up in the last `span` hours while page
   * views kept their pace (see `quietSignups`). Each span in use is read once
   * for every product.
   */
  async function checkSignupTraffic() {
    const at = now()
    const [signups, open, saved] = await Promise.all([
      listSignupEvents(deps.db, null),
      listOpenIncidentKeys(deps.db, 'traffic_no_signups'),
      deps.db
        .selectFrom('alert_rule')
        .select('params')
        .where('kind', '=', 'traffic_no_signups')
        .execute(),
    ])
    const spans = new Set<number>([RULE_SPAN_DEFAULT])
    for (const row of saved) {
      const span = (row.params as Record<string, number> | null)?.span
      if (typeof span === 'number') spans.add(signupSpan({ span }))
    }
    const bySpan = new Map<number, Awaited<ReturnType<typeof signupTraffic>>>()
    for (const span of spans)
      bySpan.set(span, await signupTraffic(deps.clickhouse, at, span, signups))
    const keyOf = (projectId: string) => `usage:${projectId}:signups:traffic`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const products = new Map<string, string>()
    for (const rows of bySpan.values()) for (const r of rows) products.set(r.projectId, r.orgId)
    const changed = new Set<string>()
    const seen = new Set<string>()
    for (const [projectId, orgId] of products) {
      const key = keyOf(projectId)
      const rule = await ruleFor(deps.db, orgId, projectId, 'traffic_no_signups')
      const span = signupSpan(rule.params)
      const row = bySpan.get(span)?.find((r) => r.projectId === projectId)
      if (!row) continue
      seen.add(key)
      const judged = quietSignups(row, rule.params)
      const quiet = rule.level !== 'off' && judged.quiet
      if (quiet && !openKeys.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId,
          projectId,
          kind: 'traffic_no_signups',
          dedupeKey: key,
          data: {
            hours: span,
            views: row.views,
            usualViews: Math.round(judged.usualViews),
            expected: Math.round(judged.expected * 10) / 10,
          },
          at,
        })
        if (opened) changed.add(orgId)
      } else if (!quiet && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
      }
    }
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * "Visits but no charges": no charge at all in the last `quiet` hours while
   * page views kept their pace (see `quietCharges`). Each span in use is read
   * once for every product.
   */
  async function checkChargeTraffic() {
    const at = now()
    const [open, saved] = await Promise.all([
      listOpenIncidentKeys(deps.db, 'traffic_no_charges'),
      deps.db
        .selectFrom('alert_rule')
        .select('params')
        .where('kind', '=', 'traffic_no_charges')
        .execute(),
    ])
    const spans = new Set<number>([CHARGE_SPAN_DEFAULT])
    for (const row of saved) {
      const quiet = (row.params as Record<string, number> | null)?.quiet
      if (typeof quiet === 'number') spans.add(chargeSpan({ quiet }))
    }
    const bySpan = new Map<number, Awaited<ReturnType<typeof chargeTraffic>>>()
    for (const span of spans) bySpan.set(span, await chargeTraffic(deps.clickhouse, at, span))
    const keyOf = (projectId: string) => `money:${projectId}:charges:traffic`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const products = new Map<string, string>()
    for (const rows of bySpan.values()) for (const r of rows) products.set(r.projectId, r.orgId)
    const changed = new Set<string>()
    const seen = new Set<string>()
    for (const [projectId, orgId] of products) {
      const key = keyOf(projectId)
      const rule = await ruleFor(deps.db, orgId, projectId, 'traffic_no_charges')
      const span = chargeSpan(rule.params)
      const row = bySpan.get(span)?.find((r) => r.projectId === projectId)
      if (!row) continue
      seen.add(key)
      const judged = quietCharges(row, rule.params)
      const quiet = rule.level !== 'off' && judged.quiet
      if (quiet && !openKeys.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId,
          projectId,
          kind: 'traffic_no_charges',
          dedupeKey: key,
          data: {
            hours: span,
            views: row.views,
            usualViews: Math.round(judged.usualViews),
            expected: Math.round(judged.expected * 10) / 10,
          },
          at,
        })
        if (opened) changed.add(orgId)
      } else if (!quiet && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
      }
    }
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /** Every product, by organization, for the daily diagnoses. */
  async function productsByOrg() {
    const rows = await deps.db.selectFrom('project').select(['id', 'org_id']).execute()
    const byOrg = new Map<string, string[]>()
    for (const r of rows) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r.id])
    return byOrg
  }

  /**
   * "Cancellations after errors": the paid subscriptions that ended in the
   * last 7 days, against the customers the product's errors hit in the last
   * 4 weeks (the `customer` tag, matched to the gateway's customer the way
   * Errors marks paying customers). See `churnAfterErrors`. Daily.
   */
  async function checkChurnAfterErrors() {
    const at = now()
    const day = 86_400_000
    const [byOrg, open] = await Promise.all([
      productsByOrg(),
      listOpenIncidentKeys(deps.db, 'churn_after_errors'),
    ])
    const keyOf = (projectId: string) => `money:${projectId}:churn:errors`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const changed = new Set<string>()
    const seen = new Set<string>()
    for (const [orgId, projectIds] of byOrg) {
      const ended = await endedSubscriptions(deps.clickhouse, {
        orgId,
        projectIds,
        from: new Date(at.getTime() - 7 * day),
        to: at,
      })
      const leaving = [...new Set(ended.map((e) => e.projectId))]
      if (leaving.length === 0) continue
      const [hits, revenue] = await Promise.all([
        issueAccounts(
          deps.clickhouse,
          { orgId, projectIds: leaving, from: new Date(at.getTime() - 28 * day), to: at },
          null,
          1000,
        ),
        customerRevenueDays(
          deps.clickhouse,
          { orgId, projectIds: leaving, from: new Date(at.getTime() - 90 * day), to: at },
          'UTC',
        ),
      ])
      for (const projectId of leaving) {
        const key = keyOf(projectId)
        seen.add(key)
        const rule = await ruleFor(deps.db, orgId, projectId, 'churn_after_errors')
        const gone = ended.filter((e) => e.projectId === projectId)
        const connections = new Set(gone.map((e) => e.connectionId))
        const paying = new Set<string>()
        for (const r of revenue)
          if (r.projectId === projectId && r.amount > 0) {
            paying.add(r.customer)
            connections.add(r.connectionId)
          }
        // Each customer the errors hit, hashed as each gateway keeps it, and its issues.
        const issuesOf = new Map<string, Set<string>>()
        for (const h of hits) {
          if (h.projectId !== projectId) continue
          for (const connectionId of connections) {
            const hash = customerHash(connectionId, h.account)
            const set = issuesOf.get(hash) ?? new Set<string>()
            set.add(h.issueId)
            issuesOf.set(hash, set)
          }
        }
        const customers = new Set(gone.map((e) => e.customer))
        const hitGone = [...customers].filter((c) => issuesOf.has(c))
        const judged = churnAfterErrors(
          {
            ended: customers.size,
            endedHit: hitGone.length,
            paying: paying.size,
            payingHit: [...paying].filter((c) => issuesOf.has(c)).length,
          },
          rule.params,
        )
        const churned = rule.level !== 'off' && judged.churned
        if (churned && !openKeys.has(key)) {
          // The issues that hit the most of those who left, first.
          const count = new Map<string, number>()
          for (const c of hitGone)
            for (const issue of issuesOf.get(c) ?? []) count.set(issue, (count.get(issue) ?? 0) + 1)
          const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, 3)
          const named = top.length
            ? await deps.db
                .selectFrom('error_issue')
                .select(['id', 'type', 'value'])
                .where(
                  'id',
                  'in',
                  top.map(([id]) => id),
                )
                .execute()
            : []
          const opened = await openIncident(deps.db, {
            orgId,
            projectId,
            kind: 'churn_after_errors',
            dedupeKey: key,
            data: {
              count: customers.size,
              hit: hitGone.length,
              percent: judged.percent,
              usualPercent: judged.usualPercent,
              issues: top.map(([id, customers]) => {
                const issue = named.find((n) => n.id === id)
                return {
                  id,
                  type: issue?.type ?? '',
                  value: (issue?.value ?? '').slice(0, 200),
                  count: customers,
                }
              }),
            },
            at,
          })
          if (opened) changed.add(orgId)
        } else if (!churned && openKeys.has(key)) {
          if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
        }
      }
    }
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * "AI cost growing faster than revenue": each product's AI calls (what the
   * app reported, priced) and revenue (paid less refunded, in the
   * organization's currency) of the last 7 whole days against the weekly
   * average of the 4 weeks before. See `aiOutgrowsRevenue`. Daily.
   */
  async function checkAiRevenue() {
    const at = now()
    const [byOrg, open] = await Promise.all([
      productsByOrg(),
      listOpenIncidentKeys(deps.db, 'ai_outgrows_revenue'),
    ])
    const keyOf = (projectId: string) => `money:${projectId}:ai:revenue`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const changed = new Set<string>()
    const seen = new Set<string>()
    for (const [orgId, projectIds] of byOrg) {
      const settings = await getOrganizationSettings(deps.db, orgId)
      const today = dayIn(at, settings.timeZone)
      const first = addDays(today, -35)
      // A day early: the rows are days in the organization's time zone.
      const scope = {
        orgId,
        projectIds,
        from: new Date(Date.parse(`${first}T00:00:00Z`) - 86_400_000),
        to: at,
      }
      const ai = await aiDayCosts(deps.clickhouse, scope, settings.timeZone)
      if (ai.length === 0) continue
      const withAi = [...new Set(ai.map((r) => r.projectId))]
      const [payments, rates] = await Promise.all([
        paymentDays(deps.clickhouse, { ...scope, projectIds: withAi }, settings.timeZone),
        fxRates(deps.db, first, today),
      ])
      const weeks = new Map<
        string,
        { ai: number; aiBefore: number; revenue: number; revenueBefore: number }
      >()
      const of = (projectId: string) => {
        const w = weeks.get(projectId) ?? { ai: 0, aiBefore: 0, revenue: 0, revenueBefore: 0 }
        weeks.set(projectId, w)
        return w
      }
      for (const r of ai) {
        const which = weekOf(r.day, today)
        if (which === 'week') of(r.projectId).ai += r.cost
        else if (which === 'before') of(r.projectId).aiBefore += r.cost
      }
      for (const p of payments) {
        const which = weekOf(p.day, today)
        if (!which) continue
        const net =
          convertMinor(p.paid - p.refunded, p.currency, settings.currency, p.day, rates, true) ?? 0
        if (which === 'week') of(p.projectId).revenue += net
        else of(p.projectId).revenueBefore += net
      }
      for (const [projectId, week] of weeks) {
        const key = keyOf(projectId)
        seen.add(key)
        const rule = await ruleFor(deps.db, orgId, projectId, 'ai_outgrows_revenue')
        const judged = aiOutgrowsRevenue(week, rule.params)
        const outgrows = rule.level !== 'off' && judged.outgrows
        if (outgrows && !openKeys.has(key)) {
          // The week's AI cost in the organization's currency, for its share of revenue.
          const aiMinor = convertMinor(
            Math.round(week.ai * 10 ** currencyDigits('USD')),
            'USD',
            settings.currency,
            today,
            rates,
            true,
          )
          const opened = await openIncident(deps.db, {
            orgId,
            projectId,
            kind: 'ai_outgrows_revenue',
            dedupeKey: key,
            data: {
              // US dollars as they are: never rounded.
              aiWeek: week.ai,
              aiUsual: judged.aiUsual,
              percent: judged.aiRise,
              revenueRise: judged.revenueRise,
              revenue: Math.round(week.revenue),
              revenueUsual: Math.round(judged.revenueUsual),
              currency: settings.currency,
              share:
                aiMinor !== null && week.revenue > 0
                  ? Math.round((aiMinor / week.revenue) * 1000) / 10
                  : null,
            },
            at,
          })
          if (opened) changed.add(orgId)
        } else if (!outgrows && openKeys.has(key)) {
          if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
        }
      }
    }
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * "New issue": one notice per issue seen for the first time, for products
   * whose rule sends it (off by default). The notice goes out with the next
   * message run and closes itself.
   */
  async function onNewIssues(issues: NewIssue[]) {
    const at = now()
    const sends = new Map<string, boolean>()
    let opened = false
    for (const issue of issues) {
      let on = sends.get(issue.projectId)
      if (on === undefined) {
        const rule = await ruleFor(deps.db, issue.orgId, issue.projectId, 'new_issue')
        on = rule.level === 'emergency'
        sends.set(issue.projectId, on)
      }
      if (!on) continue
      const incident = await openIncident(deps.db, {
        orgId: issue.orgId,
        projectId: issue.projectId,
        kind: 'new_issue',
        dedupeKey: `errors:issue:${issue.issueId}:new`,
        data: {
          issueId: issue.issueId,
          type: issue.type.slice(0, 200),
          value: issue.value.slice(0, 300),
          culprit: issue.culprit.slice(0, 200),
        },
        at,
      })
      if (incident) opened = true
    }
    if (opened) await wake()
  }

  /**
   * Opens "Key event stopped" for each key event silent longer than its rule
   * allows at this hour, and closes it when the next one arrives (not when the
   * hour turns quiet). An unmarked key event's emergency closes without a
   * message.
   */
  async function checkKeyEvents() {
    const at = now()
    const [keys, open] = await Promise.all([
      listKeyEvents(deps.db, null),
      listOpenIncidentKeys(deps.db, 'key_event_stopped'),
    ])
    const keyOf = (projectId: string, event: string) => `usage:${projectId}:${event}:stopped`
    const openByKey = new Map(open.map((row) => [row.dedupe_key, row]))
    const changed = new Set<string>()
    const marked = new Set(keys.map((k) => keyOf(k.projectId, k.event)))
    for (const row of open) {
      if (!marked.has(row.dedupe_key)) {
        await resolveIncident(deps.db, row.dedupe_key, at, { silent: true })
      }
    }
    if (keys.length === 0) return
    const rates = await keyEventRates(deps.clickhouse, keys, at)
    for (const rate of rates) {
      const key = keyOf(rate.projectId, rate.event)
      const incident = openByKey.get(key)
      if (incident) {
        if (rate.last && rate.last > new Date(incident.started_at)) {
          if (await resolveIncident(deps.db, key, at)) changed.add(rate.orgId)
        }
        continue
      }
      const rule = await ruleFor(deps.db, rate.orgId, rate.projectId, 'key_event_stopped')
      if (rule.level === 'off' || !rate.last) continue
      const wait = stoppedAfter(rate, rule.params)
      const silent = (at.getTime() - rate.last.getTime()) / 60_000
      if (wait === null || silent < wait) continue
      const opened = await openIncident(deps.db, {
        orgId: rate.orgId,
        projectId: rate.projectId,
        kind: 'key_event_stopped',
        dedupeKey: key,
        data: {
          event: rate.event,
          last: rate.last.toISOString(),
          normal: Math.round(rate.normal * 10) / 10,
          minutes: wait,
        },
        at,
      })
      if (opened) changed.add(rate.orgId)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  let serviceNormalCache: {
    at: number
    byKey: Map<string, { daysSeen: number; longestQuiet: number }>
  } | null = null

  /**
   * Opens "Service went quiet" for each service of a product (its logs, spans
   * and metrics) not heard for longer than it allows, and closes it when it
   * sends again. Automatic services are judged only at times they send on
   * almost every day (SERVICE_STEADY_DAYS), against the longest quiet they had
   * at that time; a service set off never opens one (an open one closes silently),
   * and a fixed one waits its minutes at any hour. Arrival times come from the
   * worker as it writes; the normal comes from ClickHouse once an hour. A
   * service not heard in a day counts as removed and never opens one; one a
   * person closed by hand waits until it sends again.
   */
  async function checkServices() {
    const store = deps.servicesHeard
    if (!store) return
    const at = now()
    const [heard, open, watches] = await Promise.all([
      store.list(),
      listOpenIncidentKeys(deps.db, 'service_silent'),
      listServiceWatches(deps.db, null),
    ])
    const changed = new Set<string>()
    const watchOf = new Map(watches.map((w) => [serviceKey(w.projectId, w.service), w]))
    const lastOf = new Map(heard.map((h) => [serviceKey(h.projectId, h.service), h]))
    for (const row of open) {
      const h = lastOf.get(row.dedupe_key)
      if (watchOf.get(row.dedupe_key)?.mode === 'off') {
        await resolveIncident(deps.db, row.dedupe_key, at, { silent: true })
        changed.add(row.org_id)
      } else if (h && h.at > new Date(row.started_at)) {
        if (await resolveIncident(deps.db, row.dedupe_key, at)) changed.add(row.org_id)
      }
    }
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const recent = heard.filter(
      (h) =>
        !openKeys.has(serviceKey(h.projectId, h.service)) &&
        watchOf.get(serviceKey(h.projectId, h.service))?.mode !== 'off' &&
        at.getTime() - h.at.getTime() < SERVICE_GONE_MINUTES * 60_000,
    )
    const products = await existingProducts(
      deps.db,
      recent.map((h) => h.projectId),
    )
    const candidates = recent.filter((h) => products.has(`${h.orgId}|${h.projectId}`))
    const automatic = candidates.filter((h) => !watchOf.has(serviceKey(h.projectId, h.service)))
    if (
      !serviceNormalCache ||
      at.getTime() - serviceNormalCache.at > SERVICE_NORMAL_TTL_MS ||
      automatic.some((h) => !serviceNormalCache?.byKey.has(serviceKey(h.projectId, h.service)))
    ) {
      const normals = await serviceNormals(deps.clickhouse, automatic, at)
      serviceNormalCache = {
        at: at.getTime(),
        byKey: new Map(normals.map((n) => [serviceKey(n.projectId, n.service), n])),
      }
    }
    const closed = await lastClosedByHand(
      deps.db,
      'service_silent',
      new Date(at.getTime() - SERVICE_GONE_MINUTES * 60_000),
    )
    for (const h of candidates) {
      const key = serviceKey(h.projectId, h.service)
      const closedAt = closed.get(key)
      if (closedAt && closedAt > h.at) continue
      const normal = serviceNormalCache.byKey.get(key) ?? { daysSeen: 0, longestQuiet: 0 }
      const rule = await ruleFor(deps.db, h.orgId, h.projectId, 'service_silent')
      if (rule.level === 'off') continue
      const watch = watchOf.get(key)
      const wait = serviceQuietAfter(normal, rule.params, watch)
      const silent = (at.getTime() - h.at.getTime()) / 60_000
      if (wait === null || silent < wait) continue
      const opened = await openIncident(deps.db, {
        orgId: h.orgId,
        projectId: h.projectId,
        kind: 'service_silent',
        dedupeKey: key,
        data: {
          service: h.service,
          last: h.at.toISOString(),
          longest: normal.longestQuiet,
          minutes: wait,
          ...(watch?.mode === 'fixed' ? { fixed: true } : {}),
        },
        at,
      })
      if (opened) changed.add(h.orgId)
    }
    await store.forget(new Date(at.getTime() - SERVICE_FORGET_DAYS * 86_400_000))
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  let rhythmCache: { at: number; rows: EventRhythm[] } | null = null

  /**
   * Opens "Products stopped together" when `products` or more steady products
   * of an organization are quiet at once (see quiet.ts): one signal for the
   * organization, on the product that stopped first, naming all of them. It
   * closes when fewer than `products` of those it named are still quiet. The
   * rhythm of the day before comes from ClickHouse once an hour.
   */
  async function checkQuietProducts() {
    const store = deps.eventsHeard
    if (!store) return
    const at = now()
    const [heard, open] = await Promise.all([
      store.list(),
      deps.db
        .selectFrom('incident')
        .select(['dedupe_key', 'org_id', 'project_id', 'started_at', 'data'])
        .where('kind', '=', 'products_quiet')
        .where('resolved_at', 'is', null)
        .execute(),
    ])
    if (!rhythmCache || at.getTime() - rhythmCache.at > 3_600_000) {
      rhythmCache = { at: at.getTime(), rows: await eventRhythms(deps.clickhouse, at) }
    }
    const products = await existingProducts(
      deps.db,
      rhythmCache.rows.map((r) => r.projectId),
    )
    const rhythms = rhythmCache.rows.filter((r) => products.has(`${r.orgId}|${r.projectId}`))
    const firstOf = new Map<string, string>()
    for (const r of rhythms) if (!firstOf.has(r.orgId)) firstOf.set(r.orgId, r.projectId)
    const rules = new Map<string, Awaited<ReturnType<typeof ruleFor>>>()
    for (const [orgId, projectId] of firstOf) {
      rules.set(orgId, await ruleFor(deps.db, orgId, projectId, 'products_quiet'))
    }
    const keyOf = (orgId: string) => `quality:${orgId}:products:quiet`
    const changed = new Set<string>()
    const openOrgs = new Set<string>()
    for (const row of open) {
      openOrgs.add(row.org_id)
      const rule = rules.get(row.org_id)
      const data = (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) as {
        products?: { id: string }[]
      }
      const listed = (data.products ?? []).map((p) => p.id)
      const least = rule?.params.products ?? 2
      if (rule?.level === 'off' || stillQuiet(listed, heard, new Date(row.started_at)) < least) {
        if (await resolveIncident(deps.db, row.dedupe_key, at)) changed.add(row.org_id)
      }
    }
    const found = findQuiet(heard, rhythms, (orgId) => rules.get(orgId)?.params ?? {}, at)
    for (const org of found) {
      const rule = rules.get(org.orgId)
      if (!rule || rule.level === 'off' || openOrgs.has(org.orgId)) continue
      const first = org.quiet[0]
      if (!first || org.quiet.length < (rule.params.products ?? 2)) continue
      const names = await productNames(
        deps.db,
        org.quiet.map((q) => q.projectId),
      )
      const opened = await openIncident(deps.db, {
        orgId: org.orgId,
        projectId: first.projectId,
        kind: 'products_quiet',
        dedupeKey: keyOf(org.orgId),
        data: {
          products: org.quiet.map((q) => ({
            id: q.projectId,
            name: names.get(q.projectId) ?? '',
            last: q.last.toISOString(),
          })),
          count: org.quiet.length,
          steady: org.steady,
          all: org.quiet.length === org.steady,
        },
        at,
      })
      if (opened) changed.add(org.orgId)
    }
    await store.forget(new Date(at.getTime() - 2 * 86_400_000))
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Event alert: each enabled alert counts (or sums) its filtered event in
   * each product it watches over its window, from when it was turned on. A
   * product that crosses the limit gets an emergency (or a signal, by the
   * alert's level); it closes when the window falls back. "Fewer than" waits
   * one whole window after the alert was turned on or changed, and for every
   * product it watches only those that sent the event in the last week, so a
   * product that never sends it does not open an emergency. An alert deleted,
   * switched off or moved to another product closes its emergencies silently.
   */
  async function checkEventAlerts() {
    const at = now()
    const [alerts, open] = await Promise.all([
      listEventAlerts(deps.db, null),
      listOpenIncidentKeys(deps.db, 'event_alert'),
    ])
    const keyOf = (alertId: string, projectId: string) => `events:${alertId}:${projectId}`
    const live = new Map(alerts.map((a) => [a.id, a]))
    const changed = new Set<string>()
    for (const row of open) {
      const [, alertId = '', projectId = ''] = row.dedupe_key.split(':')
      const alert = live.get(alertId)
      if (!alert || (alert.projectId !== null && alert.projectId !== projectId))
        await resolveIncident(deps.db, row.dedupe_key, at, { silent: true })
    }
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const projectsByOrg = new Map<string, string[]>()
    for (const alert of alerts) {
      let all = projectsByOrg.get(alert.orgId)
      if (!all) {
        all = (await listProjects(deps.db, alert.orgId)).map((p) => p.id)
        projectsByOrg.set(alert.orgId, all)
      }
      let watched = alert.projectId ? all.filter((id) => id === alert.projectId) : all
      if (watched.length === 0) continue
      const windowMs = alert.windowMinutes * 60_000
      const ripe = at.getTime() - alert.enabledSince.getTime() >= windowMs
      const from = new Date(Math.max(at.getTime() - windowMs, alert.enabledSince.getTime()))
      if (alert.comparison === 'fewer_than' && !alert.projectId) {
        const seen = new Set(
          await productsWithEvent(
            deps.clickhouse,
            alert.orgId,
            watched,
            alert.event,
            new Date(at.getTime() - FEWER_THAN_SEEN_DAYS * 86_400_000),
          ),
        )
        watched = watched.filter((id) => seen.has(id) || openKeys.has(keyOf(alert.id, id)))
      }
      const values = await eventAlertValues(deps.clickhouse, alert, watched, from, at)
      const byProject = new Map(values.map((v) => [v.projectId, v]))
      for (const projectId of watched) {
        const key = keyOf(alert.id, projectId)
        const found = byProject.get(projectId)
        const over = crosses(alert, found?.value ?? 0)
        if (openKeys.has(key)) {
          if (!over && (await resolveIncident(deps.db, key, at))) changed.add(alert.orgId)
          continue
        }
        if (!over || (alert.comparison === 'fewer_than' && !ripe)) continue
        const opened = await openIncident(deps.db, {
          orgId: alert.orgId,
          projectId,
          kind: 'event_alert',
          dedupeKey: key,
          level: alert.level,
          data: {
            alert: alert.name,
            alertId: alert.id,
            event: alert.event,
            filters: alert.filters,
            measure: alert.measure,
            measureProperty: alert.measureProperty,
            comparison: alert.comparison,
            threshold: alert.threshold,
            minutes: alert.windowMinutes,
            value: found?.value ?? 0,
            count: found?.count ?? 0,
            last: found?.last.toISOString() ?? null,
          },
          at,
        })
        if (opened) changed.add(alert.orgId)
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Metric alert: each enabled alert reads its metric over its window (from
   * when it was turned on, and only once a whole window has passed), per
   * product and per group. A value above or below the limit opens an
   * emergency (or a signal); back within, or no point in the whole window,
   * closes it. At most 50 groups per alert, the busiest. An alert deleted,
   * switched off or moved closes its emergencies silently.
   */
  async function checkMetricAlerts() {
    const at = now()
    const [alerts, open] = await Promise.all([
      listMetricAlerts(deps.db, null),
      listOpenIncidentKeys(deps.db, 'metric_alert'),
    ])
    const keyOf = (alertId: string, projectId: string, group: string) =>
      `metrics:${alertId}:${projectId}:${encodeURIComponent(group)}`
    const live = new Map(alerts.map((a) => [a.id, a]))
    const changed = new Set<string>()
    for (const row of open) {
      const [, alertId = '', projectId = ''] = row.dedupe_key.split(':')
      const alert = live.get(alertId)
      if (!alert || (alert.projectId !== null && alert.projectId !== projectId))
        await resolveIncident(deps.db, row.dedupe_key, at, { silent: true })
    }
    const projectsByOrg = new Map<string, string[]>()
    for (const alert of alerts) {
      let all = projectsByOrg.get(alert.orgId)
      if (!all) {
        all = (await listProjects(deps.db, alert.orgId)).map((p) => p.id)
        projectsByOrg.set(alert.orgId, all)
      }
      const watched = alert.projectId ? all.filter((id) => id === alert.projectId) : all
      if (watched.length === 0) continue
      const windowMs = alert.windowMinutes * 60_000
      const ripe = at.getTime() - alert.enabledSince.getTime() >= windowMs
      const prefix = `metrics:${alert.id}:`
      const mine = open.filter((row) => row.dedupe_key.startsWith(prefix))
      if (!ripe && mine.length === 0) continue
      const values = await metricValues(
        deps.clickhouse,
        {
          orgId: alert.orgId,
          projectIds: watched,
          from: new Date(at.getTime() - windowMs),
          to: at,
        },
        { name: alert.metric, filters: alert.filters },
        alert.agg,
        alert.groupBy,
      )
      const seen = new Set<string>()
      for (const v of values) {
        const key = keyOf(alert.id, v.projectId, v.group)
        seen.add(key)
        const over = metricCrosses(alert, v.value)
        if (mine.some((row) => row.dedupe_key === key)) {
          if (!over && (await resolveIncident(deps.db, key, at))) changed.add(alert.orgId)
          continue
        }
        if (!over || !ripe) continue
        const opened = await openIncident(deps.db, {
          orgId: alert.orgId,
          projectId: v.projectId,
          kind: 'metric_alert',
          dedupeKey: key,
          level: alert.level,
          data: {
            alert: alert.name,
            alertId: alert.id,
            metric: alert.metric,
            agg: alert.agg,
            group: v.group,
            groupBy: alert.groupBy,
            comparison: alert.comparison,
            threshold: alert.threshold,
            minutes: alert.windowMinutes,
            value: v.value,
          },
          at,
        })
        if (opened) changed.add(alert.orgId)
      }
      // No point at all in the window: nothing to compare, so it closes.
      for (const row of mine) {
        if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
          changed.add(alert.orgId)
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Log alert: each saved search with Alert on runs over the lines since it was
   * turned on (at most the last hour). A product with a match in the quiet
   * spell (`silence` minutes) gets an emergency; it closes once the spell
   * passes with no match. A search deleted or switched off closes its
   * emergencies without a message.
   */
  async function checkLogAlerts() {
    const at = now()
    const [searches, open] = await Promise.all([
      listLogSearches(deps.db, null),
      listOpenIncidentKeys(deps.db, 'log_alert'),
    ])
    const keyOf = (searchId: string, projectId: string) => `logs:${searchId}:${projectId}`
    const live = new Set(searches.map((s) => s.id))
    const changed = new Set<string>()
    for (const row of open) {
      const searchId = row.dedupe_key.split(':')[1] ?? ''
      if (!live.has(searchId)) await resolveIncident(deps.db, row.dedupe_key, at, { silent: true })
    }
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const projectsByOrg = new Map<string, { id: string; slug: string }[]>()
    for (const search of searches) {
      let projects = projectsByOrg.get(search.orgId)
      if (!projects) {
        projects = (await listProjects(deps.db, search.orgId)).map((p) => ({
          id: p.id,
          slug: p.slug,
        }))
        projectsByOrg.set(search.orgId, projects)
      }
      const query = compileLogQuery(
        parseLogQuery(search.query),
        new Map(projects.map((p) => [p.slug, p.id])),
      )
      const hourAgo = new Date(at.getTime() - LONGEST_LOG_SILENCE * 60_000)
      const since = search.alertSince && search.alertSince > hourAgo ? search.alertSince : hourAgo
      const matches = await logMatches(
        deps.clickhouse,
        search.orgId,
        projects.map((p) => p.id),
        query,
        since,
        at,
      )
      const byProject = new Map(matches.map((m) => [m.projectId, m]))
      for (const project of projects) {
        const key = keyOf(search.id, project.id)
        const match = byProject.get(project.id)
        const rule = await ruleFor(deps.db, search.orgId, project.id, 'log_alert')
        const silence = Math.min(LONGEST_LOG_SILENCE, Math.max(1, rule.params.silence ?? 15))
        const recent = match && at.getTime() - match.last.getTime() < silence * 60_000
        if (openKeys.has(key)) {
          if (!recent && (await resolveIncident(deps.db, key, at))) changed.add(search.orgId)
          continue
        }
        if (!recent || rule.level === 'off') continue
        const opened = await openIncident(deps.db, {
          orgId: search.orgId,
          projectId: project.id,
          kind: 'log_alert',
          dedupeKey: key,
          data: {
            search: search.name,
            searchId: search.id,
            query: search.query,
            count: match.count,
            window: Math.max(1, Math.round((at.getTime() - since.getTime()) / 60_000)),
            minutes: silence,
            last: match.last.toISOString(),
          },
          at,
        })
        if (opened) changed.add(search.orgId)
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Opens "Payments failing" in each product where at least `percent` of the
   * charges of the last 15 minutes failed, with at least `charges` of them,
   * and closes it when the share falls back under (or no charge is left in
   * the window).
   */
  async function checkPaymentsFailing() {
    const at = now()
    const [rates, open] = await Promise.all([
      paymentRates(deps.clickhouse, new Date(at.getTime() - PAYMENTS_WINDOW_MINUTES * 60_000)),
      listOpenIncidentKeys(deps.db, 'payments_failing'),
    ])
    const keyOf = (projectId: string) => `money:${projectId}:failing`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const rate of rates) {
      const key = keyOf(rate.projectId)
      seen.add(key)
      const rule = await ruleFor(deps.db, rate.orgId, rate.projectId, 'payments_failing')
      const failing = rule.level !== 'off' && paymentsFailing(rate, rule.params)
      if (failing && !openKeys.has(key)) {
        const total = rate.paid + rate.failed
        const opened = await openIncident(deps.db, {
          orgId: rate.orgId,
          projectId: rate.projectId,
          kind: 'payments_failing',
          dedupeKey: key,
          data: {
            failed: rate.failed,
            total,
            percent: Math.round((rate.failed / total) * 100),
            minutes: PAYMENTS_WINDOW_MINUTES,
          },
          at,
        })
        if (opened) changed.add(rate.orgId)
      } else if (!failing && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(rate.orgId)
      }
    }
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Cost runaway: a product's AI spend in its latest hour with data (the last
   * 6 hours) reaches `times` its normal hour and at least `dollars` US dollars.
   * Normal is the last 7 whole days' average hour. Shared accounts are divided
   * as their split says (traffic counts as equal parts here). Ends when the
   * latest hour falls back under, or after 6 hours without spend.
   */
  async function checkCostRunaway() {
    const at = now()
    const today = Math.floor(at.getTime() / 86_400_000) * 86_400_000
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
    const [connections, shares, hours, base, open] = await Promise.all([
      listAllConnections(deps.db),
      listCostShares(deps.db, null),
      listCostHours(deps.db, null, new Date(at.getTime() - RUNAWAY_HOURS * 3_600_000)),
      costTotalsByTag(deps.db, day(today - 7 * 86_400_000), day(today - 86_400_000)),
      listOpenIncidentKeys(deps.db, 'cost_runaway'),
    ])
    const ai = new Map(
      connections
        .filter((c) => costProvider(c.integration)?.kind === 'ai')
        .map((c) => [c.id, c] as const),
    )
    const sharesOf = new Map<string, CostShare[]>()
    for (const s of shares) {
      const list = sharesOf.get(s.connectionId) ?? []
      list.push(s)
      sharesOf.set(s.connectionId, list)
    }
    const allocate = (connectionId: string, tag: string, amount: number) => {
      const mode = (ai.get(connectionId)?.split ?? 'equal') as SplitMode
      return splitCost(
        { tag, amount },
        sharesOf.get(connectionId) ?? [],
        mode === 'traffic' ? 'equal' : mode,
      )
    }
    const orgOf = new Map<string, string>()
    const normal = new Map<string, number>()
    for (const row of base) {
      if (!ai.has(row.connectionId)) continue
      for (const [project, amount] of allocate(row.connectionId, row.tag, row.amount)) {
        normal.set(project, (normal.get(project) ?? 0) + amount / (7 * 24))
        orgOf.set(project, row.orgId)
      }
    }
    // Each connection's latest hour with data, and what each product spent in it.
    const latest = new Map<string, number>()
    for (const h of hours)
      if (ai.has(h.connectionId))
        latest.set(h.connectionId, Math.max(latest.get(h.connectionId) ?? 0, h.hour.getTime()))
    const spent = new Map<string, { hour: number; amount: number }>()
    for (const h of hours) {
      if (!ai.has(h.connectionId) || h.hour.getTime() !== latest.get(h.connectionId)) continue
      for (const [project, amount] of allocate(h.connectionId, h.tag, h.amount)) {
        const was = spent.get(project)
        const hour = h.hour.getTime()
        if (!was || hour > was.hour) spent.set(project, { hour, amount })
        else if (hour === was.hour) was.amount += amount
        orgOf.set(project, h.orgId)
      }
    }
    const keyOf = (projectId: string) => `costs:${projectId}:runaway`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const [projectId, hour] of spent) {
      const orgId = orgOf.get(projectId)
      if (!orgId) continue
      const key = keyOf(projectId)
      seen.add(key)
      const rule = await ruleFor(deps.db, orgId, projectId, 'cost_runaway')
      const usual = normal.get(projectId) ?? 0
      const running = rule.level !== 'off' && costRunaway(hour.amount, usual, rule.params)
      if (running && !openKeys.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId,
          projectId,
          kind: 'cost_runaway',
          dedupeKey: key,
          data: {
            // Cents as they are: a normal hour of 0.3 cents is not 0.
            spent: hour.amount,
            normal: usual,
            times: usual > 0 ? Math.round((hour.amount / usual) * 10) / 10 : 0,
            hour: new Date(hour.hour).toISOString(),
          },
          at,
        })
        if (opened) changed.add(orgId)
      } else if (!running && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
      }
    }
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Free tier: each price set in Costs with free units or a credit, against
   * what every product sharing its provider account used this period (see
   * `priceUsage`). Opens one incident when the period reaches the price's warn
   * percent and another when the free tier runs out (the first closes then,
   * quietly); each on the product that used the most of it. The one past the
   * free tier closes, with a message, when the period renews.
   */
  async function checkFreeTiers() {
    const at = now()
    const [prices, open] = await Promise.all([
      listUsagePrices(deps.db, null),
      listOpenIncidentKeys(deps.db, 'free_tier'),
    ])
    const byOrg = new Map<string, UsagePrice[]>()
    for (const p of prices) {
      const list = byOrg.get(p.orgId) ?? []
      list.push(p)
      byOrg.set(p.orgId, list)
    }
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const [orgId, list] of byOrg) {
      const settings = await getOrganizationSettings(deps.db, orgId)
      const today = dayIn(at, settings.timeZone)
      const watched = list.filter((p) => {
        const terms = termsOn(p, today)
        return Boolean(terms?.freeQuantity || terms?.freeAmount)
      })
      if (watched.length === 0) continue
      const start = usageFrom(watched, today)
      const projects = await listProjects(deps.db, orgId)
      const [rows, rates] = await Promise.all([
        usageDayItems(
          deps.clickhouse,
          {
            orgId,
            projectIds: projects.map((p) => p.id),
            // A day early: the rows are days in the organization's time zone.
            from: new Date(Date.parse(`${start}T00:00:00Z`) - 86_400_000),
            to: at,
          },
          settings.timeZone,
        ),
        fxRates(deps.db, start, today),
      ])
      const { periods } = priceUsage(rows, watched, (amount, currency, day) =>
        convertMinor(
          amount * 10 ** currencyDigits(currency),
          currency,
          settings.currency,
          day,
          rates,
          true,
        ),
      )
      for (const price of watched) {
        const terms = termsOn(price, today)
        if (!terms) continue
        const span = periodOf(today, terms.resetDay)
        const period = periods.find((p) => p.priceId === price.id && p.from === span.from)
        if (!period) continue
        const { percent, state } = freeTierState(period)
        if (!state) continue
        const top = [...period.byProduct].sort((a, b) => b[1] - a[1])[0]?.[0]
        if (!top) continue
        const key = freeTierKey(price.id, span.from, state)
        seen.add(key)
        if (open.some((row) => row.dedupe_key === key)) continue
        const renews = new Date(Date.parse(`${span.to}T00:00:00Z`) + 86_400_000)
        const opened = await openIncident(deps.db, {
          orgId,
          projectId: top,
          kind: 'free_tier',
          dedupeKey: key,
          data: {
            priceId: price.id,
            name: [price.provider, price.item, price.account].filter(Boolean).join(' · '),
            stage: state,
            percent: Math.round(percent ?? 0),
            used: period.used,
            free: terms.freeQuantity,
            renews: renews.toISOString().slice(0, 10),
          },
          at,
        })
        if (opened) changed.add(orgId)
      }
    }
    const live = new Set(prices.map((p) => p.id))
    for (const row of open) {
      if (seen.has(row.dedupe_key)) continue
      // "Near" gives way to "past it" quietly; a deleted price goes quietly too.
      const [, , priceId, , stage] = row.dedupe_key.split(':')
      const silent = stage !== 'over' || !live.has(priceId ?? '')
      if (await resolveIncident(deps.db, row.dedupe_key, at, { silent })) changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Budgets: each product with a monthly budget in Costs, against where the
   * month lands (spent so far plus the last 7 days' pace for the days left),
   * read with the same code as the Costs page (`loadCostsWith`). Opens one
   * incident when the forecast reaches the budget's warn percent and another
   * when it passes the budget (the first closes then, quietly). The one past
   * the budget closes, with a message, when the forecast falls back under or
   * the month turns.
   */
  async function checkBudgets() {
    const at = now()
    const [byOrg, open] = await Promise.all([
      productsByOrg(),
      listOpenIncidentKeys(deps.db, 'cost_budget'),
    ])
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const orgId of byOrg.keys()) {
      const budgets = await listCostBudgets(deps.db, orgId)
      if (budgets.length === 0) continue
      const costs = await loadCostsWith(
        { db: deps.db, clickhouse: deps.clickhouse },
        orgId,
        budgets.map((b) => b.projectId),
        { period: { id: 'month' } },
        at,
        { summary: true },
      )
      const month = costs.period.from.slice(0, 7)
      for (const product of costs.byProduct) {
        const line = product.budgetLine
        const stage = product.budget
        if (!line || !stage) continue
        const rule = await ruleFor(deps.db, orgId, product.project.id, 'cost_budget')
        if (rule.level === 'off') continue
        const key = budgetKey(product.project.id, month, stage)
        seen.add(key)
        if (open.some((row) => row.dedupe_key === key)) continue
        const opened = await openIncident(deps.db, {
          orgId,
          projectId: product.project.id,
          kind: 'cost_budget',
          dedupeKey: key,
          data: {
            stage,
            // Minor units of the organization's currency, never rounded further.
            forecast: Math.round(line.forecast),
            budget: line.amount,
            warn: line.warn,
            spent: Math.round(product.cost),
            currency: costs.currency,
            month,
          },
          at,
        })
        if (opened) changed.add(orgId)
      }
    }
    for (const row of open) {
      if (seen.has(row.dedupe_key)) continue
      // "Near" gives way to "over" quietly, and a near that passes does too.
      const silent = !row.dedupe_key.endsWith(':over')
      if (await resolveIncident(deps.db, row.dedupe_key, at, { silent })) changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Sign-ups dropped, a signal: each product's last 24 hours against what
   * they usually hold (see `signupsDropped`). A product learning what is
   * normal, back within the band or with the rule off closes its signal.
   */
  async function checkSignups() {
    const at = now()
    const signupRule = await listSignupEvents(deps.db, null)
    const [rows, open] = await Promise.all([
      signupNormals(deps.clickhouse, at, signupRule),
      listOpenIncidentKeys(deps.db, 'signups_dropped'),
    ])
    const keyOf = (projectId: string) => `usage:${projectId}:signups:dropped`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const row of rows) {
      const key = keyOf(row.projectId)
      seen.add(key)
      const rule = await ruleFor(deps.db, row.orgId, row.projectId, 'signups_dropped')
      const check = signupsDropped(row, at, rule.params)
      const dropped = rule.level !== 'off' && check.dropped
      if (dropped && !openKeys.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId: row.orgId,
          projectId: row.projectId,
          kind: 'signups_dropped',
          dedupeKey: key,
          data: {
            count: row.last24h,
            expected: Math.round(check.expected),
            percent: -check.percent,
            lastWeek: Math.round((row.lastWeek / 7) * 10) / 10,
            sameHours: Math.round((row.sameHours / 4) * 10) / 10,
          },
          at,
        })
        if (opened) changed.add(row.orgId)
      } else if (!dropped && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(row.orgId)
      }
    }
    // No sign-up in 35 days: nothing to compare, and nothing left to flag.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Log volume, a signal: each product that logged in the last 15 minutes
   * against the same time on the 7 days before (see `logsOffNormal`). Opens
   * with the patterns behind it; closes when both are back within, or when the
   * product stopped logging (Service stopped sending covers that).
   */
  async function checkLogVolume() {
    const at = now()
    const [rates, open] = await Promise.all([
      logRates(deps.clickhouse, at, LOG_WINDOW_MINUTES),
      listOpenIncidentKeys(deps.db, 'log_volume'),
    ])
    const keyOf = (projectId: string) => `logs:${projectId}:volume`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    const from = new Date(at.getTime() - LOG_WINDOW_MINUTES * 60_000)
    for (const rate of rates) {
      const key = keyOf(rate.projectId)
      seen.add(key)
      const rule = await ruleFor(deps.db, rate.orgId, rate.projectId, 'log_volume')
      const reason = rule.level === 'off' ? null : logsOffNormal(rate, rule.params)
      if (reason && !openKeys.has(key)) {
        const patterns = await logPatterns(
          deps.clickhouse,
          { orgId: rate.orgId, projectIds: [rate.projectId], from, to: at },
          compileLogQuery(parseLogQuery(reason === 'errors' ? 'level>=error' : '')),
          3,
        ).catch(() => [])
        const opened = await openIncident(deps.db, {
          orgId: rate.orgId,
          projectId: rate.projectId,
          kind: 'log_volume',
          dedupeKey: key,
          data: {
            reason,
            count: rate.count,
            normal: Math.round(rate.normal * 10) / 10,
            errors: rate.errors,
            share: Math.round((rate.errors / rate.count) * 1000) / 10,
            normalShare: Math.round(rate.normalErrorShare * 1000) / 10,
            minutes: LOG_WINDOW_MINUTES,
            patterns: patterns.map((p) => ({
              id: p.id,
              count: p.count,
              example: p.example.slice(0, 300),
            })),
          },
          at,
        })
        if (opened) changed.add(rate.orgId)
      } else if (!reason && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(rate.orgId)
      }
    }
    // No line in the window: the burst is over.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * People going inactive, a signal: each product's people who went inactive
   * in the last 7 days against the 4 weeks before (see `inactiveRose`).
   */
  async function checkInactive() {
    const at = now()
    const [projects, open] = await Promise.all([
      deps.db.selectFrom('project').select(['id', 'org_id', 'inactive_days']).execute(),
      listOpenIncidentKeys(deps.db, 'people_inactive'),
    ])
    const rows = await inactiveWeeks(
      deps.clickhouse,
      projects.map((p) => ({ orgId: p.org_id, projectId: p.id, inactiveDays: p.inactive_days })),
      at,
    )
    const keyOf = (projectId: string) => `usage:${projectId}:people:inactive`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const changed = new Set<string>()
    for (const row of rows) {
      const key = keyOf(row.projectId)
      const rule = await ruleFor(deps.db, row.orgId, row.projectId, 'people_inactive')
      const check = inactiveRose(row.weeks, rule.params)
      const rose = rule.level !== 'off' && check.rose
      if (rose && !openKeys.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId: row.orgId,
          projectId: row.projectId,
          kind: 'people_inactive',
          dedupeKey: key,
          data: {
            count: row.weeks[0] ?? 0,
            expected: Math.round(check.expected),
            percent: check.percent,
            days: row.inactiveDays,
          },
          at,
        })
        if (opened) changed.add(row.orgId)
      } else if (!rose && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(row.orgId)
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Sign-ups held while activation fell, a signal per product with an
   * activation event: the people who signed up in the 7 days before
   * yesterday against the 4 weeks before them, each given a day to activate
   * (see `activationDropped`).
   */
  async function checkActivation() {
    const at = now()
    const [projects, open] = await Promise.all([
      deps.db
        .selectFrom('project')
        .select(['id', 'org_id', 'activation_event'])
        .where('activation_event', 'is not', null)
        .execute(),
      listOpenIncidentKeys(deps.db, 'activation_dropped'),
    ])
    const keyOf = (projectId: string) => `usage:${projectId}:activation`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    const byOrg = byOrgOf(projects)
    const day = 86_400_000
    // The last day has not had its day to activate yet.
    const end = new Date(at.getTime() - day)
    const start = new Date(end.getTime() - 7 * day)
    const first = new Date(start.getTime() - ACTIVATION_WEEKS * 7 * day)
    for (const [orgId, rows] of byOrg) {
      const projectIds = rows.map((p) => p.id)
      const refs = rows.map((p) => ({ projectId: p.id, event: p.activation_event as string }))
      const signups = await listSignupEvents(deps.db, orgId, projectIds)
      const [recent, usual] = await Promise.all([
        activationRates(
          deps.clickhouse,
          { orgId, projectIds, from: start, to: end },
          signups,
          refs,
          1,
        ),
        activationRates(
          deps.clickhouse,
          { orgId, projectIds, from: first, to: start },
          signups,
          refs,
          1,
        ),
      ])
      for (const project of rows) {
        const key = keyOf(project.id)
        seen.add(key)
        const now7 = recent.find((r) => r.projectId === project.id)
        const before = usual.find((r) => r.projectId === project.id)
        if (!now7 || !before) continue
        const rule = await ruleFor(deps.db, orgId, project.id, 'activation_dropped')
        const isOpen = openKeys.has(key)
        const check = activationDropped(now7, before, rule.params, isOpen)
        const dropped = rule.level !== 'off' && check.dropped
        if (dropped && !isOpen) {
          const opened = await openIncident(deps.db, {
            orgId,
            projectId: project.id,
            kind: 'activation_dropped',
            dedupeKey: key,
            data: {
              event: project.activation_event,
              signups: now7.signedUp,
              activated: now7.activated,
              percent: check.percent,
              usual: check.usual,
            },
            at,
          })
          if (opened) changed.add(orgId)
        } else if (!dropped && isOpen) {
          if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
        }
      }
    }
    // A product that dropped its activation event no longer has the signal.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Involuntary churn, a signal per product: the monthly revenue lost in the
   * last 7 days that ended after refused charges, against the 4 weeks before
   * (see `churnInvoluntary`). Per currency; the one that lost the most wins.
   */
  async function checkChurn() {
    const at = now()
    const [projects, open] = await Promise.all([
      deps.db.selectFrom('project').select(['id', 'org_id']).execute(),
      listOpenIncidentKeys(deps.db, 'churn_involuntary'),
    ])
    const keyOf = (projectId: string) => `money:${projectId}:churn`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const changed = new Set<string>()
    const week = 7 * 86_400_000
    const periods = Array.from({ length: 5 }, (_, i) => ({
      from: new Date(at.getTime() - (i + 1) * week),
      to: new Date(at.getTime() - i * week),
    }))
    for (const [orgId, rows] of byOrgOf(projects)) {
      const moves = await mrrMovements(
        deps.clickhouse,
        orgId,
        rows.map((p) => p.id),
        periods,
      )
      for (const project of rows) {
        const key = keyOf(project.id)
        const isOpen = openKeys.has(key)
        const mine = moves.filter((m) => m.projectId === project.id)
        const currencies = [...new Set(mine.map((m) => m.currency))]
        const weekOf = (currency: string, from: Date) => {
          const m = mine.find((r) => r.currency === currency && r.from.getTime() === from.getTime())
          return {
            churn: m?.churn ?? 0,
            involuntary: m?.involuntary ?? 0,
            churned: m?.customers.churned ?? 0,
          }
        }
        const rule = await ruleFor(deps.db, orgId, project.id, 'churn_involuntary')
        let found: {
          currency: string
          recent: ReturnType<typeof weekOf>
          usual: number
          share: number
        } | null = null
        for (const currency of currencies) {
          const [recent, ...before] = periods.map((p) => weekOf(currency, p.from))
          if (!recent) continue
          const check = churnInvoluntary(recent, before, rule.params, isOpen)
          if (check.involuntary && (!found || recent.involuntary > found.recent.involuntary))
            found = { currency, recent, usual: check.usual, share: check.share }
        }
        const firing = rule.level !== 'off' && found !== null
        if (found && firing && !isOpen) {
          const opened = await openIncident(deps.db, {
            orgId,
            projectId: project.id,
            kind: 'churn_involuntary',
            dedupeKey: key,
            data: {
              currency: found.currency,
              lost: found.recent.involuntary,
              churned: found.recent.churned,
              share: found.share,
              usual: found.usual,
            },
            at,
          })
          if (opened) changed.add(orgId)
        } else if (!firing && isOpen) {
          if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
        }
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * E-mail in trouble, a signal per product: its senders' hard bounces or
   * spam complaints of the last 24 hours at the rule's marks (see
   * `emailInTrouble`). A sender with no product counts for nobody.
   */
  async function checkEmail() {
    const at = now()
    const [rows, senders, open] = await Promise.all([
      emailWindowBySender(deps.clickhouse, new Date(at.getTime() - 86_400_000), at),
      deps.db
        .selectFrom('email_sender')
        .select(['org_id', 'project_id', 'connection_id', 'sender'])
        .where('project_id', 'is not', null)
        .execute(),
      listOpenIncidentKeys(deps.db, 'email_problems'),
    ])
    const productOf = new Map(
      senders.map((s) => [
        `${s.connection_id}|${s.sender}`,
        { orgId: s.org_id, projectId: s.project_id as string },
      ]),
    )
    const byProduct = new Map<
      string,
      {
        orgId: string
        projectId: string
        base: number
        hardBounced: number
        complained: number
        tags: Set<string>
      }
    >()
    for (const row of rows) {
      const owner = productOf.get(`${row.connectionId}|${row.sender}`)
      if (!owner || owner.orgId !== row.orgId) continue
      const sum = byProduct.get(owner.projectId) ?? {
        ...owner,
        base: 0,
        hardBounced: 0,
        complained: 0,
        tags: new Set<string>(),
      }
      sum.base += row.base
      sum.hardBounced += row.hardBounced
      sum.complained += row.complained
      for (const tag of row.tags) sum.tags.add(tag)
      byProduct.set(owner.projectId, sum)
    }
    const keyOf = (projectId: string) => `email:${projectId}:problems`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const changed = new Set<string>()
    const seen = new Set<string>()
    for (const sum of byProduct.values()) {
      const key = keyOf(sum.projectId)
      seen.add(key)
      const rule = await ruleFor(deps.db, sum.orgId, sum.projectId, 'email_problems')
      const isOpen = openKeys.has(key)
      const trouble = rule.level !== 'off' && emailInTrouble(sum, rule.params, isOpen)
      if (trouble && !isOpen) {
        const rates = emailRates(sum)
        const opened = await openIncident(deps.db, {
          orgId: sum.orgId,
          projectId: sum.projectId,
          kind: 'email_problems',
          dedupeKey: key,
          data: {
            emails: sum.base,
            bounced: sum.hardBounced,
            complained: sum.complained,
            bouncePercent: Math.round(rates.bouncePercent * 10) / 10,
            complaintPercent: Math.round(rates.complaintPercent * 100) / 100,
            tags: [...sum.tags].slice(0, 3),
          },
          at,
        })
        if (opened) changed.add(sum.orgId)
      } else if (!trouble && isOpen) {
        if (await resolveIncident(deps.db, key, at)) changed.add(sum.orgId)
      }
    }
    // A product that sent nothing in the window is no longer in trouble.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    await checkEmailOnboarding(at, productOf, changed)
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * E-mail and onboarding, a cross signal: a product whose people keep
   * signing up while the e-mails that let them in (welcome, confirmation,
   * password, invite, by their tag) stopped arriving or hard-bounce. It says
   * the e-mail "may" be blocking them; the recipient is never tied to a
   * person, so it compares counts, not people.
   */
  async function checkEmailOnboarding(
    at: Date,
    productOf: Map<string, { orgId: string; projectId: string }>,
    changed: Set<string>,
  ) {
    const [rows, open] = await Promise.all([
      emailAccessBySender(deps.clickhouse, at, ACCESS_TAG_PATTERN),
      listOpenIncidentKeys(deps.db, 'email_onboarding'),
    ])
    const byProduct = new Map<
      string,
      {
        orgId: string
        projectId: string
        base: number
        delivered: number
        hardBounced: number
        weekDelivered: number
      }
    >()
    for (const row of rows) {
      const owner = productOf.get(`${row.connectionId}|${row.sender}`)
      if (!owner || owner.orgId !== row.orgId) continue
      const sum = byProduct.get(owner.projectId) ?? {
        ...owner,
        base: 0,
        delivered: 0,
        hardBounced: 0,
        weekDelivered: 0,
      }
      sum.base += row.base
      sum.delivered += row.delivered
      sum.hardBounced += row.hardBounced
      sum.weekDelivered += row.weekDelivered
      byProduct.set(owner.projectId, sum)
    }
    // Sign-ups of the same 24 hours, each organization's products at once.
    const signups = new Map<string, number>()
    const orgs = new Map<string, string[]>()
    for (const sum of byProduct.values())
      orgs.set(sum.orgId, [...(orgs.get(sum.orgId) ?? []), sum.projectId])
    for (const [orgId, projectIds] of orgs) {
      const rule = await listSignupEvents(deps.db, orgId, projectIds)
      const counts = await signupsByProduct(
        deps.clickhouse,
        { orgId, projectIds, from: new Date(at.getTime() - 86_400_000), to: at },
        rule,
      )
      for (const [projectId, count] of counts) signups.set(projectId, count)
    }
    const keyOf = (projectId: string) => `email:${projectId}:onboarding`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    for (const sum of byProduct.values()) {
      const key = keyOf(sum.projectId)
      seen.add(key)
      const rule = await ruleFor(deps.db, sum.orgId, sum.projectId, 'email_onboarding')
      const isOpen = openKeys.has(key)
      const window = { ...sum, signups: signups.get(sum.projectId) ?? 0 }
      const reason = rule.level === 'off' ? null : accessBlocked(window, rule.params, isOpen)
      if (reason && !isOpen) {
        const opened = await openIncident(deps.db, {
          orgId: sum.orgId,
          projectId: sum.projectId,
          kind: 'email_onboarding',
          dedupeKey: key,
          data: {
            reason,
            signups: window.signups,
            emails: sum.base,
            delivered: sum.delivered,
            bounced: sum.hardBounced,
            bouncePercent: sum.base > 0 ? Math.round((sum.hardBounced / sum.base) * 1000) / 10 : 0,
            usual: Math.round((sum.weekDelivered / 7) * 10) / 10,
          },
          at,
        })
        if (opened) changed.add(sum.orgId)
      } else if (!reason && isOpen) {
        if (await resolveIncident(deps.db, key, at)) changed.add(sum.orgId)
      }
    }
    // No e-mail that lets people in for 8 days: nothing left to compare.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
  }

  /**
   * DKIM of the sending domains, every hour each: the key at the sender's
   * selector (Resend's own, one seen in the e-mail's headers, or one a
   * person typed). A domain without a key, or with a short one, that sent in
   * the last 7 days opens a signal on its product. Needs the security DNS
   * resolver; a resolver that answers no TXT at all checks nothing.
   */
  async function checkDkimRecords() {
    const resolver = deps.security?.resolver
    if (!resolver) return
    const at = now()
    const due = await emailSendersToCheck(deps.db, at, 86_400_000)
    const domains = due.filter((d) => isMailDomain(d.sender) && d.dkim_selector)
    if (domains.length === 0) return
    if (!(await resolverAnswersTxt(resolver))) return
    const recent = new Date(at.getTime() - 7 * 86_400_000)
    const changed = new Set<string>()
    for (const sender of domains.slice(0, 200)) {
      const check = await checkDkim(resolver, sender.sender, sender.dkim_selector as string)
      if (!check) continue
      await saveDkimCheck(deps.db, sender.connection_id, sender.sender, { ...check, at })
      if (!sender.project_id) continue
      const key = `email:${sender.connection_id}:${sender.sender}:dkim`
      const [openRow] = (await listOpenIncidentKeys(deps.db, 'email_dkim')).filter(
        (row) => row.dedupe_key === key,
      )
      const seenRow = await deps.db
        .selectFrom('email_sender')
        .select('seen_at')
        .where('connection_id', '=', sender.connection_id)
        .where('sender', '=', sender.sender)
        .executeTakeFirst()
      const bad = check.status !== 'ok' && (seenRow?.seen_at ?? at) >= recent
      if (bad && !openRow) {
        const opened = await openIncident(deps.db, {
          orgId: sender.org_id,
          projectId: sender.project_id,
          kind: 'email_dkim',
          dedupeKey: key,
          data: {
            name: sender.sender,
            selector: sender.dkim_selector,
            status: check.status,
            detail: check.detail,
          },
          at,
        })
        if (opened) changed.add(sender.org_id)
      } else if (!bad && openRow) {
        if (await resolveIncident(deps.db, key, at)) changed.add(sender.org_id)
      }
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * NPS dropped, a signal: each product with an NPS survey, the answers of the
   * last 30 days against the 30 before (see `npsDropped`). Answers of a
   * survey turned off still count; a deleted survey's do not.
   */
  async function checkNps() {
    const at = now()
    const [surveys, open] = await Promise.all([
      deps.db
        .selectFrom('survey')
        .select(['id', 'org_id', 'project_id'])
        .where('kind', '=', 'nps')
        .execute(),
      listOpenIncidentKeys(deps.db, 'nps_dropped'),
    ])
    const byOrg = new Map<string, { projects: Set<string>; surveys: string[] }>()
    for (const s of surveys) {
      const org = byOrg.get(s.org_id) ?? { projects: new Set<string>(), surveys: [] }
      org.projects.add(s.project_id)
      org.surveys.push(s.id)
      byOrg.set(s.org_id, org)
    }
    const keyOf = (projectId: string) => `usage:${projectId}:nps:dropped`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const [orgId, org] of byOrg) {
      const rows = await npsWindows(deps.clickhouse, orgId, [...org.projects], org.surveys, at)
      for (const row of rows) {
        const key = keyOf(row.projectId)
        seen.add(key)
        const rule = await ruleFor(deps.db, orgId, row.projectId, 'nps_dropped')
        const check = npsDropped(row, rule.params)
        const dropped = rule.level !== 'off' && check.dropped
        if (dropped && !openKeys.has(key)) {
          const opened = await openIncident(deps.db, {
            orgId,
            projectId: row.projectId,
            kind: 'nps_dropped',
            dedupeKey: key,
            data: { value: check.now, expected: check.before, count: check.answers },
            at,
          })
          if (opened) changed.add(orgId)
        } else if (!dropped && openKeys.has(key)) {
          if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
        }
      }
    }
    // No NPS answers any more (or the survey deleted): nothing left to flag.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Failed logins, a signal: each product that picked its failed-login event,
   * the last hour against its hourly normal of the week before (see
   * `loginsSpiked`). An hour back under the rule, or the rule off, closes it.
   */
  async function checkLogins() {
    const at = now()
    const [projects, open] = await Promise.all([
      deps.db
        .selectFrom('project')
        .select(['id', 'org_id', 'login_failed_event'])
        .where('login_failed_event', 'is not', null)
        .execute(),
      listOpenIncidentKeys(deps.db, 'login_failures'),
    ])
    const rows = await loginFailureHours(
      deps.clickhouse,
      projects.map((p) => ({
        orgId: p.org_id,
        projectId: p.id,
        event: p.login_failed_event as string,
      })),
      at,
    )
    const keyOf = (projectId: string) => `security:${projectId}:logins:failed`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const row of rows) {
      const key = keyOf(row.projectId)
      seen.add(key)
      const rule = await ruleFor(deps.db, row.orgId, row.projectId, 'login_failures')
      const check = loginsSpiked(row.lastHour, row.week, rule.params)
      const spiked = rule.level !== 'off' && check.spiked
      if (spiked && !openKeys.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId: row.orgId,
          projectId: row.projectId,
          kind: 'login_failures',
          dedupeKey: key,
          data: {
            count: row.lastHour,
            expected: Math.round(check.expected * 10) / 10,
            times: check.times,
            event: row.event,
          },
          at,
        })
        if (opened) changed.add(row.orgId)
      } else if (!spiked && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(row.orgId)
      }
    }
    // A product that no longer has the event chosen closes its signal.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Page views dropped, a signal: each product's page views in the last 24
   * hours against its week, while its server kept its pace (see
   * `pageviewsDropped`). Back within, learning or the rule off closes it.
   */
  async function checkPageviews() {
    const at = now()
    const [rows, open] = await Promise.all([
      pageviewNormals(deps.clickhouse, at),
      listOpenIncidentKeys(deps.db, 'pageviews_dropped'),
    ])
    const keyOf = (projectId: string) => `traffic:${projectId}:pageviews:dropped`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const row of rows) {
      const key = keyOf(row.projectId)
      seen.add(key)
      const rule = await ruleFor(deps.db, row.orgId, row.projectId, 'pageviews_dropped')
      const check = pageviewsDropped(row, at, rule.params)
      const dropped = rule.level !== 'off' && check.dropped
      if (dropped && !openKeys.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId: row.orgId,
          projectId: row.projectId,
          kind: 'pageviews_dropped',
          dedupeKey: key,
          data: {
            count: row.pageviews.last24h,
            expected: Math.round(check.expected),
            percent: -check.percent,
            server: check.server,
            serverPercent: check.serverPercent,
          },
          at,
        })
        if (opened) changed.add(row.orgId)
      } else if (!dropped && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(row.orgId)
      }
    }
    // No page view in 8 days: "Traffic stopped" is another rule; nothing left here.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Disks filling up: each server disk's line over three days (see
   * `diskFilling`), on the product whose key its collector uses. A disk that
   * stopped sending for a day, or is clear again, closes.
   */
  async function checkDisks() {
    const at = now()
    const [trends, open, closedByHand] = await Promise.all([
      diskTrends(deps.clickhouse, at),
      listOpenIncidentKeys(deps.db, 'disk_filling'),
      // Closed by hand: someone knows (or cleaned up); wait a day before telling again.
      lastClosedByHand(deps.db, 'disk_filling', new Date(at.getTime() - 86_400_000)),
    ])
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    const keyOf = (projectId: string, host: string, mountpoint: string) =>
      `infra:${projectId}:disk:${host}:${mountpoint}`
    for (const trend of trends) {
      const key = keyOf(trend.projectId, trend.host, trend.mountpoint)
      seen.add(key)
      const rule = await ruleFor(deps.db, trend.orgId, trend.projectId, 'disk_filling')
      const isOpen = openKeys.has(key)
      const { filling, hoursLeft } = diskFilling(trend, rule.params, isOpen)
      const tell = rule.level !== 'off' && filling
      if (tell && !isOpen && !closedByHand.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId: trend.orgId,
          projectId: trend.projectId,
          kind: 'disk_filling',
          dedupeKey: key,
          data: {
            name: `${trend.host} ${trend.mountpoint}`,
            host: trend.host,
            mountpoint: trend.mountpoint,
            percent: Math.round(trend.current * 1000) / 10,
            hoursLeft: hoursLeft === null ? null : Math.round(hoursLeft),
            perDay: Math.round(trend.perHour * 24 * 1000) / 10,
          },
          at,
        })
        if (opened) changed.add(trend.orgId)
      } else if (!tell && isOpen) {
        if (await resolveIncident(deps.db, key, at)) changed.add(trend.orgId)
      }
    }
    // A disk that sent nothing for three days is gone (or its collector is).
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /** Organizations with a gateway connected, and their products. */
  async function moneyOrgs() {
    const connections = await listAllConnections(deps.db)
    const orgs = [
      ...new Set(connections.filter((c) => moneyGateway(c.integration)).map((c) => c.org_id)),
    ]
    return Promise.all(
      orgs.map(async (orgId) => ({ orgId, projects: await listProjects(deps.db, orgId) })),
    )
  }

  /**
   * Paid and not seen, a signal: new customers of the last week the product
   * did not name after paying, against the 4 weeks before (see `paidNotSeen`).
   */
  async function checkPaidNotSeen() {
    const at = now()
    const [orgs, open] = await Promise.all([
      moneyOrgs(),
      listOpenIncidentKeys(deps.db, 'paid_not_seen'),
    ])
    const keyOf = (projectId: string) => `money:${projectId}:unseen`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const { orgId, projects } of orgs) {
      const rows = await newCustomerSightings(
        deps.clickhouse,
        orgId,
        projects.map((p) => p.id),
        at,
      )
      for (const row of rows) {
        const key = keyOf(row.projectId)
        seen.add(key)
        const rule = await ruleFor(deps.db, orgId, row.projectId, 'paid_not_seen')
        const check = paidNotSeen(row, rule.params, openKeys.has(key))
        const unseen = rule.level !== 'off' && check.unseen
        if (unseen && !openKeys.has(key)) {
          const opened = await openIncident(deps.db, {
            orgId,
            projectId: row.projectId,
            kind: 'paid_not_seen',
            dedupeKey: key,
            data: {
              count: row.recentUnseen,
              total: row.recent,
              percent: check.share,
              usual: check.usual,
            },
            at,
          })
          if (opened) changed.add(orgId)
        } else if (!unseen && openKeys.has(key)) {
          if (await resolveIncident(deps.db, key, at)) changed.add(orgId)
        }
      }
    }
    // A product that stopped naming customers, or lost its gateway: nothing left to flag.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Errors on the buying path, a signal: people hit errors on its pages in the
   * last 6 hours while the paid charges of those hours fell (see
   * `checkoutBroken`). Only products with errors there are read for sales.
   */
  async function checkCheckoutErrors() {
    const at = now()
    const [errors, open] = await Promise.all([
      checkoutErrors(deps.clickhouse, new Date(at.getTime() - CHECKOUT_HOURS * 3_600_000), at),
      listOpenIncidentKeys(deps.db, 'checkout_errors'),
    ])
    const keyOf = (projectId: string) => `money:${projectId}:checkout`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const sales = new Map(
      (
        await salesPace(
          deps.clickhouse,
          errors.map((e) => e.projectId),
          at,
          CHECKOUT_HOURS,
        )
      ).map((s) => [s.projectId, s] as const),
    )
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const row of errors) {
      const key = keyOf(row.projectId)
      seen.add(key)
      const pace = sales.get(row.projectId) ?? { recent: 0, usual: 0 }
      const rule = await ruleFor(deps.db, row.orgId, row.projectId, 'checkout_errors')
      const check = checkoutBroken(row.people, pace, rule.params, openKeys.has(key))
      const broken = rule.level !== 'off' && check.broken
      if (broken && !openKeys.has(key)) {
        const opened = await openIncident(deps.db, {
          orgId: row.orgId,
          projectId: row.projectId,
          kind: 'checkout_errors',
          dedupeKey: key,
          data: {
            count: row.people,
            events: row.events,
            pages: row.pages,
            total: pace.recent,
            expected: Math.round(pace.usual * 10) / 10,
            percent: check.drop,
            hours: CHECKOUT_HOURS,
          },
          at,
        })
        if (opened) changed.add(row.orgId)
      } else if (!broken && openKeys.has(key)) {
        if (await resolveIncident(deps.db, key, at)) changed.add(row.orgId)
      }
    }
    // No error on the buying path in 6 hours: over.
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  /**
   * Customers who cost more than they pay, a signal: each paying customer's
   * costs in the last 30 days (as Costs counts them, units without an amount
   * at the price set there) against what they pay a month: their
   * subscriptions now, else what they paid in the 30 days (see `unprofitable`).
   */
  async function checkUnprofitable() {
    const at = now()
    const [orgs, open] = await Promise.all([
      moneyOrgs(),
      listOpenIncidentKeys(deps.db, 'customer_unprofitable'),
    ])
    const keyOf = (projectId: string) => `money:${projectId}:unprofitable`
    const openKeys = new Set(open.map((row) => row.dedupe_key))
    const seen = new Set<string>()
    const changed = new Set<string>()
    for (const { orgId, projects } of orgs) {
      if (projects.length === 0) continue
      const settings = await getOrganizationSettings(deps.db, orgId)
      const today = dayIn(at, settings.timeZone)
      const from = new Date(at.getTime() - 30 * 86_400_000)
      const scope = { orgId, projectIds: projects.map((p) => p.id), from, to: at }
      const [costs, revenue, subscriptions, prices, rates] = await Promise.all([
        customerCostDays(deps.clickhouse, scope, settings.timeZone),
        customerRevenueDays(deps.clickhouse, scope, settings.timeZone),
        customerMrrNow(deps.clickhouse, orgId, scope.projectIds, at),
        listUsagePrices(deps.db, orgId),
        fxRates(deps.db, dayIn(from, settings.timeZone), today),
      ])
      if (costs.length === 0) continue
      const currency = settings.currency
      const digits = currencyDigits(currency)
      const convert = (minor: number, from: string, day: string) =>
        convertMinor(minor, from, currency, day, rates, true) ?? 0
      const months = new Map<string, CustomerMonth>()
      const month = (projectId: string, customer: string) => {
        const key = `${projectId}:${customer}`
        let found = months.get(key)
        if (!found) {
          found = { projectId, customer, cost: 0, revenue: 0 }
          months.set(key, found)
        }
        return found
      }
      // As Costs counts a customer: at list price, units without an amount at the price set.
      for (const row of costs) {
        let cost = convert(row.amount * 10 ** currencyDigits(row.currency), row.currency, row.day)
        if (row.unpriced > 0) {
          const price = priceFor(prices, row.projectId, row.provider, row.item)
          const terms = price ? termsOn(price, row.day) : undefined
          if (terms?.unitPrice != null)
            cost += convert(
              row.unpriced * terms.unitPrice * 10 ** currencyDigits(terms.currency),
              terms.currency,
              row.day,
            )
        }
        month(row.projectId, row.customer).cost += cost
      }
      // The gateway's id is kept hashed with its connection.
      const connectionsOf = new Map<string, Set<string>>()
      for (const r of [...revenue, ...subscriptions]) {
        const set = connectionsOf.get(r.projectId) ?? new Set<string>()
        set.add(r.connectionId)
        connectionsOf.set(r.projectId, set)
      }
      const byHash = new Map<string, CustomerMonth>()
      for (const m of months.values())
        for (const connectionId of connectionsOf.get(m.projectId) ?? [])
          byHash.set(`${m.projectId}:${customerHash(connectionId, m.customer)}`, m)
      const monthly = new Map<CustomerMonth, number>()
      for (const s of subscriptions) {
        const m = byHash.get(`${s.projectId}:${s.customer}`)
        if (m) monthly.set(m, (monthly.get(m) ?? 0) + convert(s.mrr, s.currency, today))
      }
      const paid = new Map<CustomerMonth, number>()
      for (const r of revenue) {
        const m = byHash.get(`${r.projectId}:${r.customer}`)
        if (m) paid.set(m, (paid.get(m) ?? 0) + convert(r.amount, r.currency, r.day))
      }
      for (const m of months.values()) m.revenue = monthly.get(m) ?? paid.get(m) ?? 0
      for (const project of projects) {
        const key = keyOf(project.id)
        const rule = await ruleFor(deps.db, orgId, project.id, 'customer_unprofitable')
        const over =
          rule.level === 'off'
            ? []
            : unprofitable(
                [...months.values()].filter((m) => m.projectId === project.id),
                rule.params,
                digits,
              )
        if (over.length > 0) seen.add(key)
        if (over.length > 0 && !openKeys.has(key)) {
          const opened = await openIncident(deps.db, {
            orgId,
            projectId: project.id,
            kind: 'customer_unprofitable',
            dedupeKey: key,
            data: {
              count: over.length,
              currency,
              cost: Math.round(over.reduce((sum, m) => sum + m.cost, 0)),
              revenue: Math.round(over.reduce((sum, m) => sum + m.revenue, 0)),
              customers: over.slice(0, 5).map((m) => ({
                id: m.customer,
                cost: Math.round(m.cost),
                revenue: Math.round(m.revenue),
              })),
            },
            at,
          })
          if (opened) changed.add(orgId)
        }
      }
    }
    for (const row of open) {
      if (!seen.has(row.dedupe_key) && (await resolveIncident(deps.db, row.dedupe_key, at)))
        changed.add(row.org_id)
    }
    if (changed.size > 0) {
      await wake()
      await tell(changed, 'incidents')
    }
  }

  return {
    onTransition,
    onSlow,
    onDnsAnswer,
    notify,
    onNewIssues,
    checkCerts,
    checkSecurity,
    checkSeo,
    checkErrorSpikes,
    checkDeployErrors,
    checkDeploySignups,
    checkDeploySecurity,
    checkSignupTraffic,
    checkChargeTraffic,
    checkChurnAfterErrors,
    checkAiRevenue,
    checkKeyEvents,
    checkServices,
    checkLogAlerts,
    checkLogVolume,
    checkEventAlerts,
    checkMetricAlerts,
    checkPaymentsFailing,
    checkCostRunaway,
    checkFreeTiers,
    checkBudgets,
    checkSignups,
    checkPageviews,
    checkInactive,
    checkNps,
    checkActivation,
    checkChurn,
    checkLogins,
    checkQuietProducts,
    checkDisks,
    checkPaidNotSeen,
    checkCheckoutErrors,
    checkUnprofitable,
    checkEmail,
    checkDkimRecords,
  }
}

export type Alerts = ReturnType<typeof createAlerts>

export async function registerAlertJobs(boss: PgBoss, alerts: Alerts, log: Logger) {
  await boss.createQueue(ALERT_QUEUES.notify)
  await boss.schedule(ALERT_QUEUES.notify, '* * * * *')
  await boss.work(ALERT_QUEUES.notify, async () => {
    await alerts.notify()
  })
  await boss.createQueue(ALERT_QUEUES.security)
  await boss.schedule(ALERT_QUEUES.security, '*/10 * * * *')
  await boss.work(ALERT_QUEUES.security, async () => {
    await alerts.checkSecurity().catch((err) => log.warn({ err }, 'security checks failed'))
    await alerts
      .checkDeploySecurity()
      .catch((err) => log.warn({ err }, 'deploy security check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.seo)
  await boss.schedule(ALERT_QUEUES.seo, '5-59/10 * * * *')
  await boss.work(ALERT_QUEUES.seo, async () => {
    await alerts.checkSeo().catch((err) => log.warn({ err }, 'SEO checks failed'))
  })
  await boss.createQueue(ALERT_QUEUES.certs)
  await boss.schedule(ALERT_QUEUES.certs, '41 * * * *')
  await boss.work(ALERT_QUEUES.certs, async () => {
    await alerts.checkCerts().catch((err) => log.warn({ err }, 'certificate check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.errors)
  await boss.schedule(ALERT_QUEUES.errors, '* * * * *')
  await boss.work(ALERT_QUEUES.errors, async () => {
    await alerts.checkErrorSpikes().catch((err) => log.warn({ err }, 'error spike check failed'))
    await alerts.checkDeployErrors().catch((err) => log.warn({ err }, 'deploy errors check failed'))
    await alerts
      .checkDeploySignups()
      .catch((err) => log.warn({ err }, 'deploy sign-ups check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.usage)
  await boss.schedule(ALERT_QUEUES.usage, '* * * * *')
  await boss.work(ALERT_QUEUES.usage, async () => {
    await alerts.checkKeyEvents().catch((err) => log.warn({ err }, 'key event check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.services)
  await boss.schedule(ALERT_QUEUES.services, '* * * * *')
  await boss.work(ALERT_QUEUES.services, async () => {
    await alerts.checkServices().catch((err) => log.warn({ err }, 'service check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.logs)
  await boss.schedule(ALERT_QUEUES.logs, '* * * * *')
  await boss.work(ALERT_QUEUES.logs, async () => {
    await alerts.checkLogAlerts().catch((err) => log.warn({ err }, 'log alert check failed'))
    // Every 5 minutes: it reads an hour of each of the 7 days before.
    if (new Date().getUTCMinutes() % 5 === 0) {
      await alerts.checkLogVolume().catch((err) => log.warn({ err }, 'log volume check failed'))
    }
  })
  await boss.createQueue(ALERT_QUEUES.events)
  await boss.schedule(ALERT_QUEUES.events, '* * * * *')
  await boss.work(ALERT_QUEUES.events, async () => {
    await alerts.checkEventAlerts().catch((err) => log.warn({ err }, 'event alert check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.metrics)
  await boss.schedule(ALERT_QUEUES.metrics, '* * * * *')
  await boss.work(ALERT_QUEUES.metrics, async () => {
    await alerts.checkMetricAlerts().catch((err) => log.warn({ err }, 'metric alert check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.money)
  await boss.schedule(ALERT_QUEUES.money, '* * * * *')
  await boss.work(ALERT_QUEUES.money, async () => {
    await alerts
      .checkPaymentsFailing()
      .catch((err) => log.warn({ err }, 'payments failing check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.costs)
  await boss.schedule(ALERT_QUEUES.costs, '*/10 * * * *')
  await boss.work(ALERT_QUEUES.costs, async () => {
    await alerts.checkCostRunaway().catch((err) => log.warn({ err }, 'cost runaway check failed'))
    await alerts.checkFreeTiers().catch((err) => log.warn({ err }, 'free tier check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.budgets)
  await boss.schedule(ALERT_QUEUES.budgets, '27 * * * *')
  await boss.work(ALERT_QUEUES.budgets, async () => {
    await alerts.checkBudgets().catch((err) => log.warn({ err }, 'budget check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.signups)
  await boss.schedule(ALERT_QUEUES.signups, '7 * * * *')
  await boss.work(ALERT_QUEUES.signups, async () => {
    await alerts.checkSignups().catch((err) => log.warn({ err }, 'sign-ups check failed'))
    await alerts
      .checkSignupTraffic()
      .catch((err) => log.warn({ err }, 'visits without sign-ups check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.logins)
  await boss.schedule(ALERT_QUEUES.logins, '7 * * * *')
  await boss.work(ALERT_QUEUES.logins, async () => {
    await alerts.checkLogins().catch((err) => log.warn({ err }, 'failed logins check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.quiet)
  await boss.schedule(ALERT_QUEUES.quiet, '*/5 * * * *')
  await alerts.checkActivation().catch((err) => log.warn({ err }, 'activation check failed'))
  await alerts.checkChurn().catch((err) => log.warn({ err }, 'involuntary churn check failed'))
  await boss.work(ALERT_QUEUES.quiet, async () => {
    await alerts
      .checkQuietProducts()
      .catch((err) => log.warn({ err }, 'products stopped together check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.inactive)
  await boss.schedule(ALERT_QUEUES.inactive, '23 6 * * *')
  await boss.work(ALERT_QUEUES.inactive, async () => {
    await alerts.checkInactive().catch((err) => log.warn({ err }, 'inactive people check failed'))
    await alerts.checkNps().catch((err) => log.warn({ err }, 'NPS check failed'))
    await alerts
      .checkChurnAfterErrors()
      .catch((err) => log.warn({ err }, 'cancellations after errors check failed'))
    await alerts
      .checkAiRevenue()
      .catch((err) => log.warn({ err }, 'AI cost against revenue check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.pageviews)
  await boss.schedule(ALERT_QUEUES.pageviews, '13 * * * *')
  await boss.work(ALERT_QUEUES.pageviews, async () => {
    await alerts.checkPageviews().catch((err) => log.warn({ err }, 'page views check failed'))
    await alerts
      .checkChargeTraffic()
      .catch((err) => log.warn({ err }, 'visits without charges check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.disks)
  await boss.schedule(ALERT_QUEUES.disks, '17,47 * * * *')
  await boss.work(ALERT_QUEUES.disks, async () => {
    await alerts.checkDisks().catch((err) => log.warn({ err }, 'disk check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.paidNotSeen)
  await boss.schedule(ALERT_QUEUES.paidNotSeen, '37 */6 * * *')
  await boss.work(ALERT_QUEUES.paidNotSeen, async () => {
    await alerts.checkPaidNotSeen().catch((err) => log.warn({ err }, 'paid not seen check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.checkout)
  await boss.schedule(ALERT_QUEUES.checkout, '*/15 * * * *')
  await boss.work(ALERT_QUEUES.checkout, async () => {
    await alerts
      .checkCheckoutErrors()
      .catch((err) => log.warn({ err }, 'checkout errors check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.unprofitable)
  await boss.schedule(ALERT_QUEUES.unprofitable, '29 7 * * *')
  await boss.work(ALERT_QUEUES.unprofitable, async () => {
    await alerts
      .checkUnprofitable()
      .catch((err) => log.warn({ err }, 'unprofitable customers check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.email)
  await boss.schedule(ALERT_QUEUES.email, '4,19,34,49 * * * *')
  await boss.work(ALERT_QUEUES.email, async () => {
    await alerts.checkEmail().catch((err) => log.warn({ err }, 'e-mail check failed'))
  })
  await boss.createQueue(ALERT_QUEUES.dkim)
  await boss.schedule(ALERT_QUEUES.dkim, '37 * * * *')
  await boss.work(ALERT_QUEUES.dkim, async () => {
    await alerts.checkDkimRecords().catch((err) => log.warn({ err }, 'DKIM check failed'))
  })
}

/**
 * Whether a disk should be told (it fills in `hours` or fewer, or holds
 * `full` percent) and, once told, whether it is clear again: a little under
 * both, so a disk at the edge does not open and close all day.
 */
export function diskFilling(
  trend: { current: number; perHour: number; points: number },
  params: Record<string, number>,
  open: boolean,
): { filling: boolean; hoursLeft: number | null } {
  const hours = params.hours ?? 48
  const full = (params.full ?? 90) / 100
  const hoursLeft = hoursUntilFull(trend)
  const margin = open ? { hours: 1.5, full: 0.02 } : { hours: 1, full: 0 }
  const filling =
    trend.current >= full - margin.full || (hoursLeft !== null && hoursLeft <= hours * margin.hours)
  return { filling, hoursLeft }
}

/** Rows grouped by their organization, in the order first seen. */
function byOrgOf<T extends { org_id: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const row of rows) out.set(row.org_id, [...(out.get(row.org_id) ?? []), row])
  return out
}

/**
 * True when the last hour's failed logins are at least `failures` and `times`
 * the hourly normal of the week before (168 hours; a quiet week counts one an
 * hour, so a handful of typos is never a spike).
 */
export function loginsSpiked(lastHour: number, week: number, params: Record<string, number>) {
  const expected = week / 168
  const least = params.failures ?? 20
  const factor = params.times ?? 5
  const spiked = lastHour >= least && lastHour >= factor * Math.max(expected, 1)
  return {
    spiked,
    expected,
    times: expected > 0 ? Math.round((lastHour / expected) * 10) / 10 : null,
  }
}

/**
 * True when this week's people going inactive (`weeks[0]`) are at least
 * `people` and `rise` percent over the average of the 4 weeks before. With
 * fewer than 4 weeks of history the average counts the weeks it has.
 */
export function inactiveRose(
  weeks: number[],
  params: Record<string, number>,
): { rose: boolean; expected: number; percent: number } {
  const [now = 0, ...before] = weeks
  const expected = before.length ? before.reduce((a, b) => a + b, 0) / before.length : 0
  const percent = expected > 0 ? Math.round(((now - expected) / expected) * 100) : 0
  const rose =
    now >= (params.people ?? 10) &&
    expected > 0 &&
    now >= expected * (1 + (params.rise ?? 50) / 100)
  return { rose, expected, percent }
}

/**
 * True when a product's NPS of the last 30 days is at least `points` under the
 * 30 days before, with at least `answers` answers in each: fewer say little.
 */
export function npsDropped(
  windows: { recent: Record<number, number>; before: Record<number, number> },
  params: Record<string, number>,
): { dropped: boolean; now: number | null; before: number | null; answers: number } {
  const recent = npsOf(windows.recent)
  const before = npsOf(windows.before)
  const enough = params.answers ?? 20
  const dropped =
    recent.nps !== null &&
    before.nps !== null &&
    recent.answers >= enough &&
    before.answers >= enough &&
    before.nps - recent.nps >= (params.points ?? 10)
  return { dropped, now: recent.nps, before: before.nps, answers: recent.answers }
}

/** Hours of spend "Cost runaway" looks back on for each product's latest hour. */
export const RUNAWAY_HOURS = 6

/**
 * True when an hour's spend (cents) reaches `times` the normal hour and at
 * least `dollars` US dollars. A product with no history runs away at that much.
 */
export function costRunaway(
  spent: number,
  normal: number,
  params: Record<string, number>,
): boolean {
  const times = params.times ?? 3
  const minimum = (params.dollars ?? 5) * 100
  return spent >= Math.max(minimum, times * normal)
}

/** Minutes of charges "Payments failing" looks at. */
export const PAYMENTS_WINDOW_MINUTES = 15

/** True when enough charges failed: `percent` of them, and at least `charges` charges. */
export function paymentsFailing(
  rate: { paid: number; failed: number },
  params: Record<string, number>,
): boolean {
  const total = rate.paid + rate.failed
  const percent = params.percent ?? 20
  const charges = params.charges ?? 10
  return total >= charges && total > 0 && (rate.failed / total) * 100 >= percent
}

/** Days of sign-ups a product needs before "Sign-ups dropped" knows its normal. */
export const SIGNUPS_LEARNING_DAYS = 28

/**
 * Sign-ups dropped: expected = shape × level. The level is the 7 days before
 * the last 24 hours; the shape is the part of a week those 24 weekday hours
 * held over the 4 weeks before, so a quiet Sunday expects few and a campaign
 * week lifts what is expected. It drops when the last 24 hours are `drop`
 * percent or more under the expected, with at least `signups` expected, so a
 * small product going from 2 to 1 is not "−50%".
 */
export function signupsDropped(
  row: Pick<SignupNormal, 'last24h' | 'lastWeek' | 'sameHours' | 'fourWeeks' | 'oldest'>,
  at: Date,
  params: Record<string, number>,
): { learning: boolean; expected: number; percent: number; dropped: boolean } {
  const learning = at.getTime() - row.oldest.getTime() < SIGNUPS_LEARNING_DAYS * 86_400_000
  const expected = row.fourWeeks > 0 ? row.lastWeek * (row.sameHours / row.fourWeeks) : 0
  const percent = expected > 0 ? Math.round(((row.last24h - expected) / expected) * 100) : 0
  const dropped =
    !learning &&
    expected >= (params.signups ?? 10) &&
    row.last24h <= expected * (1 - (params.drop ?? 30) / 100)
  return { learning, expected, percent, dropped }
}

/** Days of page views a product needs before "Page views dropped" knows its normal. */
export const PAGEVIEWS_LEARNING_DAYS = 7

/**
 * Page views dropped: the last 24 hours `drop` percent or more under the
 * daily average of the 7 days before, with at least `views` a day expected,
 * while the server's own count (server spans, else log lines) fell less than
 * half as much. A quiet Sunday lowers both and raises nothing; fewer people
 * lowers both too. Only page views falling alone means the script stopped
 * counting people who still came.
 */
export function pageviewsDropped(
  row: Pick<PageviewNormal, 'pageviews' | 'oldest' | 'spans' | 'logs'>,
  at: Date,
  params: Record<string, number>,
): {
  expected: number
  percent: number
  server: 'spans' | 'logs' | null
  serverPercent: number
  dropped: boolean
} {
  const drop = params.drop ?? 30
  const learning = at.getTime() - row.oldest.getTime() < PAGEVIEWS_LEARNING_DAYS * 86_400_000
  const expected = row.pageviews.lastWeek / 7
  const percent =
    expected > 0 ? Math.round(((row.pageviews.last24h - expected) / expected) * 100) : 0
  const server =
    row.spans && row.spans.lastWeek > 0
      ? { kind: 'spans' as const, ...row.spans }
      : row.logs && row.logs.lastWeek > 0
        ? { kind: 'logs' as const, ...row.logs }
        : null
  const serverDay = server ? server.lastWeek / 7 : 0
  const serverPercent =
    server && serverDay > 0 ? Math.round(((server.last24h - serverDay) / serverDay) * 100) : 0
  const dropped =
    !learning &&
    server !== null &&
    expected >= (params.views ?? 100) &&
    percent <= -drop &&
    serverPercent > -drop / 2
  return { expected, percent, server: server?.kind ?? null, serverPercent, dropped }
}

/** Runs `work` on every item, at most `size` at a time, keeping the order. */
export async function inBatches<T, R>(
  items: T[],
  size: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < items.length; i += size) {
    results.push(...(await Promise.all(items.slice(i, i + size).map(work))))
  }
  return results
}

/** The hours "Deploy and fewer sign-ups" watches: 1 to 24. */
export function signupHours(params: Record<string, number>) {
  return Math.min(24, Math.max(1, Math.round(params.after ?? 2)))
}

/** The span "Visits but no sign-ups" reads: 1 to 24 hours. */
export function signupSpan(params: Record<string, number>) {
  return Math.min(24, Math.max(1, Math.round(params.span ?? RULE_SPAN_DEFAULT)))
}

const RULE_SPAN_DEFAULT = 6

/**
 * True when the sign-ups of a window fell `fall` percent or more under the
 * average of the same window on the days before, with at least `expect` of
 * them expected (so a product going from 2 to 0 is not judged).
 */
export function signupsFell(
  around: { now: number; before: number[] },
  params: Record<string, number>,
): { fell: boolean; expected: number; percent: number } {
  const expected =
    around.before.length > 0 ? around.before.reduce((a, b) => a + b, 0) / around.before.length : 0
  const fall = params.fall ?? 60
  const percent = expected > 0 ? Math.round(((expected - around.now) / expected) * 100) : 0
  const fell = expected >= (params.expect ?? 5) && around.now <= expected * (1 - fall / 100)
  return { fell, expected, percent }
}

/**
 * True when a product had no sign-up in its span while page views kept at
 * least `traffic` percent of the same hours on the 7 days before, and at
 * least `expect` sign-ups were expected in them.
 */
export function quietSignups(
  row: { signups: number; views: number; signupsBefore: number; viewsBefore: number },
  params: Record<string, number>,
): { quiet: boolean; expected: number; usualViews: number } {
  const expected = row.signupsBefore / 7
  const usualViews = row.viewsBefore / 7
  const quiet =
    row.signups === 0 &&
    expected >= (params.expect ?? 3) &&
    usualViews > 0 &&
    row.views >= usualViews * ((params.traffic ?? 70) / 100)
  return { quiet, expected, usualViews }
}

/** A connection's kind, token (decrypted) and address, as the code host clients take it. */
function hostAuth(
  host: { kind: HostAuth['kind']; secret: string; base_url: string | null },
  secret: string,
): HostAuth {
  return { kind: host.kind, token: decryptSecret(host.secret, secret), baseUrl: host.base_url }
}
