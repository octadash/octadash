import {
  type AccountDay,
  type AccountEvent,
  accountActivity,
  accountDetail,
  accountLastSeen,
  customerHash,
  customerNames,
  customerRevenueDays,
  getOrganizationSettings,
  groupNames,
  issueHeads,
} from '@octadash/db'
import { type CostsState, costPeriod } from '@/lib/costs'
import { startOfDay } from '@/lib/traffic'
import { services } from './context'
import { type CustomerCost, loadCosts } from './costs'

/**
 * Accounts: the customers a product names (`$customer`, or PostHog's
 * `$groups`), each with what it did, what broke for it and what it paid and
 * cost, the same numbers as Costs. An account seen in the last 90 days and
 * quiet for the last 14 is inactive.
 */

export const INACTIVE_DAYS = 14
/** How far back an account still counts as one of the product's. */
export const ACCOUNT_WINDOW_DAYS = 90
const DAY = 86_400_000
/** Accounts listed at most; the busiest first. */
export const MAX_CUSTOMERS = 1000

export interface CustomerRow {
  id: string
  /** `$customer_name`, or PostHog's group name; null when the app never named it. */
  name: string | null
  events: number
  people: number
  errors: number
  issues: number
  /** The last event or error in the last 90 days; null when only Costs knows it. */
  lastSeen: Date | null
  inactive: boolean
  revenue: number
  cost: number
  profit: number
  margin: number | null
}

export interface CustomersData {
  timeZone: string
  currency: string
  period: { from: string; to: string }
  accounts: CustomerRow[]
  /** Accounts seen in the last 90 days, quiet for the last 14. */
  inactive: number
  /** False when a query failed: the numbers may be short. */
  complete: boolean
}

interface Project {
  id: string
  name: string
  slug: string
}

const dayOf = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)

async function base(orgId: string, project: Project, state: CostsState, now: Date) {
  const settings = await getOrganizationSettings(services().db, orgId)
  const { timeZone, currency } = settings
  const period = costPeriod(state.period, dayOf(now, timeZone))
  const scope = {
    orgId,
    projectIds: [project.id],
    from: startOfDay(new Date(`${period.from}T12:00:00Z`), timeZone),
    to: now,
    timeZone,
  }
  const window = {
    orgId,
    projectIds: [project.id],
    from: new Date(now.getTime() - ACCOUNT_WINDOW_DAYS * DAY),
    to: now,
  }
  return { timeZone, currency, period, scope, window }
}

const isInactive = (lastSeen: Date | null, now: Date) =>
  lastSeen !== null && now.getTime() - lastSeen.getTime() >= INACTIVE_DAYS * DAY

const money = (row: CustomerCost | undefined) => ({
  revenue: row?.revenue ?? 0,
  cost: row?.cost ?? 0,
  profit: row?.profit ?? 0,
  margin: row?.margin ?? null,
})

/** Every account of one product: what it did in the period and what it paid and cost. */
export async function loadCustomers(
  orgId: string,
  project: Project,
  state: CostsState,
  now = new Date(),
): Promise<CustomersData> {
  const { clickhouse } = services()
  const { timeZone, currency, period, scope, window } = await base(orgId, project, state, now)
  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const [activity, lastSeen, eventNames, posthogNames] = await Promise.all([
    safe(() => accountActivity(clickhouse, scope, MAX_CUSTOMERS), []),
    safe(() => accountLastSeen(clickhouse, window), new Map<string, Date>()),
    safe(() => customerNames(clickhouse, window), new Map<string, string>()),
    safe(() => groupNames(clickhouse, window), new Map<string, string>()),
  ])
  const key = (id: string) => `${project.id}:${id}`
  const ids = new Set<string>(activity.map((a) => a.account))
  for (const k of lastSeen.keys()) ids.add(k.slice(project.id.length + 1))
  const costs = await safe(
    () => loadCosts(orgId, [project.id], state, now, { customers: [...ids] }),
    null,
  )
  // Costs also knows customers that only a cost or a payment named.
  for (const c of costs?.customers ?? []) if (c.revenue !== 0 || c.cost !== 0) ids.add(c.id)
  const byId = new Map(activity.map((a) => [a.account, a]))
  const costById = new Map((costs?.customers ?? []).map((c) => [c.id, c]))
  const accounts: CustomerRow[] = [...ids].slice(0, MAX_CUSTOMERS).map((id) => {
    const a = byId.get(id)
    const seen = lastSeen.get(key(id)) ?? a?.lastSeen ?? null
    const last = a?.lastSeen && seen && a.lastSeen > seen ? a.lastSeen : seen
    return {
      id,
      name: eventNames.get(key(id)) ?? posthogNames.get(key(id)) ?? null,
      events: a?.events ?? 0,
      people: a?.people ?? 0,
      errors: a?.errors ?? 0,
      issues: a?.issues ?? 0,
      lastSeen: last,
      inactive: isInactive(last, now),
      ...money(costById.get(id)),
    }
  })
  accounts.sort((x, y) => y.events - x.events || y.errors - x.errors || y.revenue - x.revenue)
  return {
    timeZone,
    currency,
    period: { from: period.from, to: period.to },
    accounts,
    inactive: accounts.filter((a) => a.inactive).length,
    complete: complete && (costs?.complete ?? false),
  }
}

export interface CustomerIssueLine {
  id: string
  type: string
  value: string
  count: number
  last: Date | null
}

export interface CustomerData {
  timeZone: string
  currency: string
  period: { from: string; to: string }
  account: CustomerRow
  days: AccountDay[]
  events: AccountEvent[]
  issues: CustomerIssueLine[]
  complete: boolean
}

/** One account of one product in the period. */
export async function loadCustomer(
  orgId: string,
  project: Project,
  id: string,
  state: CostsState,
  now = new Date(),
): Promise<CustomerData> {
  const { db, clickhouse } = services()
  const { timeZone, currency, period, scope, window } = await base(orgId, project, state, now)
  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const [detail, lastSeen, eventNames, posthogNames, costs] = await Promise.all([
    safe(() => accountDetail(clickhouse, scope, id), {
      people: 0,
      days: [],
      events: [],
      issues: [],
    }),
    safe(() => accountLastSeen(clickhouse, window), new Map<string, Date>()),
    safe(() => customerNames(clickhouse, window), new Map<string, string>()),
    safe(() => groupNames(clickhouse, window), new Map<string, string>()),
    safe(() => loadCosts(orgId, [project.id], state, now, { customers: [id] }), null),
  ])
  const heads = await safe(
    () =>
      issueHeads(
        db,
        detail.issues.map((i) => i.issueId),
      ),
    [],
  )
  const head = new Map(heads.map((h) => [h.id, h]))
  const key = `${project.id}:${id}`
  const sum = (pick: (d: AccountDay) => number) => detail.days.reduce((n, d) => n + pick(d), 0)
  const periodLast = [...detail.events.map((e) => e.last), ...detail.issues.map((i) => i.last)]
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime())[0]
  const seen = lastSeen.get(key) ?? null
  const last = periodLast && (!seen || periodLast > seen) ? periodLast : seen
  return {
    timeZone,
    currency,
    period: { from: period.from, to: period.to },
    account: {
      id,
      name: eventNames.get(key) ?? posthogNames.get(key) ?? null,
      events: sum((d) => d.events),
      people: detail.people,
      errors: sum((d) => d.errors),
      issues: detail.issues.length,
      lastSeen: last,
      inactive: isInactive(last, now),
      ...money(costs?.customers.find((c) => c.id === id)),
    },
    days: detail.days,
    events: detail.events,
    issues: detail.issues.map((i) => ({
      id: i.issueId,
      type: head.get(i.issueId)?.type ?? '',
      value: head.get(i.issueId)?.value ?? '',
      count: i.count,
      last: i.last,
    })),
    complete: complete && (costs?.complete ?? false),
  }
}

/** How far back a payment makes a customer a paying one. */
export const PAYING_DAYS = 90

/**
 * Which customers paid their product in the last 90 days: a payment in Money
 * from the gateway customer with the same id. Payments keep that id hashed
 * with its connection, so each id is hashed with each connection that paid
 * the product.
 */
export async function payingCustomers(
  orgId: string,
  projectIds: string[],
  now = new Date(),
): Promise<(projectId: string, id: string) => boolean> {
  const rows = await customerRevenueDays(
    services().clickhouse,
    { orgId, projectIds, from: new Date(now.getTime() - PAYING_DAYS * DAY), to: now },
    'UTC',
  )
  const paid = new Set<string>()
  const connections = new Map<string, Set<string>>()
  for (const r of rows) {
    if (r.amount <= 0) continue
    paid.add(`${r.projectId}:${r.customer}`)
    const set = connections.get(r.projectId) ?? new Set<string>()
    set.add(r.connectionId)
    connections.set(r.projectId, set)
  }
  return (projectId, id) => {
    for (const connectionId of connections.get(projectId) ?? [])
      if (paid.has(`${projectId}:${customerHash(connectionId, id)}`)) return true
    return false
  }
}
