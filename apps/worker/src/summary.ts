import type { Logger } from '@octadash/core'
import {
  aiModelUse,
  claimSummaryDay,
  convertMinor,
  coversProduct,
  type createClickHouse,
  type Db,
  errorsByProduct,
  fxRates,
  getOrganizationSettings,
  listEnabledChannels,
  listIncidentsBetween,
  listOpenForSummary,
  listProjects,
  listSignupEvents,
  listSummaryOrganizations,
  newIssuesByProduct,
  type PaymentDay,
  type PendingIncident,
  paymentDays,
  personTargets,
  recordNotification,
  serviceLevels,
  signupsByProduct,
  trafficBreakdown,
  uptimeHistory,
} from '@octadash/db'
import type { PgBoss } from 'pg-boss'
import { alertLocale } from './alert-text'
import { channelConfig, notifiers, SEND_TIMEOUT_MS } from './alerts'
import { sendToPerson } from './person-alerts'
import { summaryMessage } from './summary-text'

export const SUMMARY_QUEUE = 'daily-summary'
/** A summary late by more than this (the worker was down) waits for the next day. */
export const SUMMARY_WINDOW_HOURS = 3

const DAY = 86_400_000

/** The organization's local day ("2026-11-28") and minutes since its midnight. */
export function localNow(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  }
}

/** "2026-11-28" moved by whole days. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
}

/** How far a zone is ahead of UTC at an instant, in milliseconds. */
function offsetAt(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(at))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const local = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
  return local - Math.floor(at / 1000) * 1000
}

/** The instant a local day starts, daylight saving included. */
export function midnight(day: string, timeZone: string): Date {
  const guess = Date.parse(`${day}T00:00:00Z`)
  const first = guess - offsetAt(guess, timeZone)
  return new Date(guess - offsetAt(first, timeZone))
}

/**
 * Whether the summary is due: at or after its hour, within the window. The
 * day it reports is the one before (`day` minus one).
 */
export function summaryDue(minutes: number, hour: number): boolean {
  return minutes >= hour * 60 && minutes < (hour + SUMMARY_WINDOW_HOURS) * 60
}

export interface SummaryCompare {
  now: number
  before: number
}

/** One product's day. Each area is null when the product shows nothing for it. */
export interface SummaryProduct {
  id: string
  name: string
  slug: string
  /** Share of checks that passed in the day. */
  uptime: number | null
  /** Emergencies (not signals) that started in the day. */
  emergencies: number
  visitors: SummaryCompare | null
  signups: SummaryCompare | null
  errors: (SummaryCompare & { newIssues: number }) | null
  /** Paid in the organization's currency, minor units. */
  paid: SummaryCompare | null
  /** Spent on AI calls, US dollars. */
  ai: SummaryCompare | null
}

export interface SummaryData {
  /** The day reported ("2026-11-27"). */
  day: string
  currency: string
  products: SummaryProduct[]
  /** Emergencies and signals still open when the summary went out. */
  open: PendingIncident[]
  /** False when ClickHouse did not answer: some numbers are missing. */
  complete: boolean
  /** On the last day of a month: its service levels, per product with monitors. */
  month?: SummaryMonth | null
}

export interface SummaryMonth {
  /** `2026-11`. */
  month: string
  products: {
    name: string
    availability: number | null
    target: number | null
    met: boolean | null
  }[]
}

const compare = (now: number | undefined, before: number | undefined): SummaryCompare | null =>
  (now ?? 0) === 0 && (before ?? 0) === 0 ? null : { now: now ?? 0, before: before ?? 0 }

/** Everything one organization's summary says about `day` and the day before it. */
export async function collectSummary(
  db: Db,
  clickhouse: ReturnType<typeof createClickHouse>,
  orgId: string,
  day: string,
): Promise<SummaryData> {
  const [settings, projects, open, signupRule] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listOpenForSummary(db, orgId),
    listSignupEvents(db, orgId),
  ])
  const { timeZone, currency } = settings
  const ids = projects.map((p) => p.id)
  const before = addDays(day, -1)
  const from = midnight(day, timeZone)
  const to = midnight(addDays(day, 1), timeZone)
  const beforeFrom = midnight(before, timeZone)
  const today = { orgId, projectIds: ids, from, to, timeZone }
  const yesterday = { orgId, projectIds: ids, from: beforeFrom, to: from, timeZone }

  let complete = true
  const safely = <T>(work: () => Promise<T>, fallback: T) =>
    work().catch(() => {
      complete = false
      return fallback
    })
  const empty = new Map<string, number>()
  const noErrors = new Map<string, { events: number; issues: number }>()
  const [
    uptime,
    incidents,
    visitors,
    visitorsBefore,
    signups,
    signupsBefore,
    errors,
    errorsBefore,
    newIssues,
    payments,
    aiNow,
    aiBefore,
    rates,
  ] = await Promise.all([
    safely(() => uptimeHistory(clickhouse, today, 'day'), new Map()),
    listIncidentsBetween(db, orgId, ids, from, to),
    safely(() => trafficBreakdown(clickhouse, today, 'product', Math.max(ids.length, 1)), []),
    safely(() => trafficBreakdown(clickhouse, yesterday, 'product', Math.max(ids.length, 1)), []),
    safely(() => signupsByProduct(clickhouse, today, signupRule), empty),
    safely(() => signupsByProduct(clickhouse, yesterday, signupRule), empty),
    safely(() => errorsByProduct(clickhouse, today), noErrors),
    safely(() => errorsByProduct(clickhouse, yesterday), noErrors),
    newIssuesByProduct(db, orgId, ids, from, to),
    safely(
      () => paymentDays(clickhouse, { orgId, projectIds: ids, from: beforeFrom, to }, timeZone),
      [] as PaymentDay[],
    ),
    safely(() => aiModelUse(clickhouse, today), []),
    safely(() => aiModelUse(clickhouse, yesterday), []),
    fxRates(db, addDays(before, -7), day),
  ])

  const visitorsOf = new Map(visitors.map((r) => [r.value, r.visitors]))
  const visitorsBeforeOf = new Map(visitorsBefore.map((r) => [r.value, r.visitors]))
  const paidOf = (projectId: string, of: string) =>
    payments
      .filter((r) => r.projectId === projectId && r.day === of)
      .reduce((sum, r) => sum + (convertMinor(r.paid, r.currency, currency, r.day, rates) ?? 0), 0)
  const spent = (rows: typeof aiNow, projectId: string) =>
    rows.filter((r) => r.projectId === projectId).reduce((sum, r) => sum + r.cost, 0)

  const products = projects.map((p): SummaryProduct => {
    const history = uptime.get(p.id)
    const ownErrors = errors.get(p.id)
    const ownErrorsBefore = errorsBefore.get(p.id)
    const errorsCompare = compare(ownErrors?.events, ownErrorsBefore?.events)
    const issues = newIssues.get(p.id) ?? 0
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      uptime: history && history.checks > 0 ? history.ups / history.checks : null,
      emergencies: incidents.filter(
        (i) => i.project_id === p.id && i.level === 'emergency' && i.started_at >= from,
      ).length,
      visitors: compare(visitorsOf.get(p.id), visitorsBeforeOf.get(p.id)),
      signups: compare(signups.get(p.id), signupsBefore.get(p.id)),
      errors:
        errorsCompare || issues > 0
          ? { ...(errorsCompare ?? { now: 0, before: 0 }), newIssues: issues }
          : null,
      paid: compare(paidOf(p.id, day), paidOf(p.id, before)),
      ai: compare(spent(aiNow, p.id), spent(aiBefore, p.id)),
    }
  })
  // The summary of a month's last day closes the month: its service levels.
  const nextDay = addDays(day, 1)
  let month: SummaryMonth | null = null
  if (nextDay.slice(0, 7) !== day.slice(0, 7)) {
    const levels = await serviceLevels(db, orgId, {
      from: midnight(`${day.slice(0, 7)}-01`, timeZone),
      to,
      projectIds: ids,
    }).catch(() => null)
    const shown = (levels ?? []).filter((p) => p.monitors.length > 0)
    if (shown.length > 0) {
      month = {
        month: day.slice(0, 7),
        products: shown.map((p) => ({
          name: p.name,
          availability: p.level.availability,
          target: p.target,
          met: p.met,
        })),
      }
    }
  }
  return { day, currency, products, open, complete, month }
}

export interface SummaryDeps {
  db: Db
  clickhouse: ReturnType<typeof createClickHouse>
  secret: string
  panelUrl: string
  log: Logger
  fetch?: typeof fetch
  now?: () => Date
}

/**
 * Sends each organization's summary once its hour came, once a day. The day
 * is claimed before sending, so two workers or a restart never send it twice;
 * a channel that fails is recorded on the channel, like an alert.
 */
export function createSummaries(deps: SummaryDeps) {
  const now = deps.now ?? (() => new Date())
  const fetchFn = deps.fetch ?? fetch

  async function sendDue() {
    const at = now()
    for (const org of await listSummaryOrganizations(deps.db)) {
      const local = localNow(at, org.timeZone)
      if (!summaryDue(local.minutes, org.hour)) continue
      try {
        await sendOne(org.orgId, org.enabled ? org.channelIds : [], local.day, at)
      } catch (err) {
        deps.log.warn({ err, org: org.orgId }, 'daily summary failed')
      }
    }
  }

  /**
   * `channelIds` are the team channels chosen (null: all of them; empty: the
   * team summary is off). The people who chose the summary get it too, on
   * their e-mail and channels, with only their products.
   */
  async function sendOne(orgId: string, channelIds: string[] | null, today: string, at: Date) {
    const channels = (await listEnabledChannels(deps.db, [orgId])).filter(
      (c) => channelIds === null || channelIds.includes(c.id),
    )
    // The summary covers every area: someone limited to some areas doesn't get it.
    const people = (await personTargets(deps.db, [orgId], 'summary')).filter(
      (person) => person.areas === null,
    )
    if (channels.length === 0 && people.length === 0) return
    const data = await collectSummary(deps.db, deps.clickhouse, orgId, addDays(today, -1))
    if (!(await claimSummaryDay(deps.db, orgId, today))) return
    const mailers = new Map()
    await Promise.all(
      people.map((person) => {
        const own: SummaryData = {
          ...data,
          products: data.products.filter((p) => coversProduct(person, p.id)),
          open: data.open.filter((i) => coversProduct(person, i.project_id)),
        }
        return sendToPerson(
          { db: deps.db, secret: deps.secret, log: deps.log, fetch: fetchFn },
          person,
          (locale) => summaryMessage(own, { now: at, locale, panelUrl: deps.panelUrl }),
          { event: 'summary', incidentIds: [] },
          mailers,
        ).catch((err: unknown) => {
          deps.log.warn({ err, user: person.userId }, 'personal summary failed')
        })
      }),
    )
    await Promise.all(
      channels.map(async (channel) => {
        let error: string | null = null
        try {
          const integration = notifiers.get(channel.integration)
          if (!integration) throw new Error(`unknown integration ${channel.integration}`)
          const config = integration.config.parse(channelConfig(channel, deps.secret))
          const message = summaryMessage(data, {
            now: at,
            locale: alertLocale(channel.locale),
            panelUrl: deps.panelUrl,
          })
          await integration.send(message, config, {
            fetch: fetchFn,
            signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
          })
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
          deps.log.warn({ channel: channel.id, error }, 'daily summary not delivered')
        }
        await recordNotification(deps.db, {
          orgId,
          channelId: channel.id,
          incidentIds: [],
          event: 'summary',
          ok: error === null,
          error,
        })
      }),
    )
  }

  return { sendDue, sendOne }
}

export async function registerSummaryJob(
  boss: PgBoss,
  summaries: ReturnType<typeof createSummaries>,
  log: Logger,
) {
  await boss.createQueue(SUMMARY_QUEUE)
  await boss.schedule(SUMMARY_QUEUE, '*/15 * * * *')
  await boss.work(SUMMARY_QUEUE, async () => {
    await summaries.sendDue().catch((err: unknown) => log.error({ err }, 'daily summaries failed'))
  })
}
