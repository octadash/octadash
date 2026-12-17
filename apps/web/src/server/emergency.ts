import {
  type CheckPoint,
  type DeployRow,
  getIncident,
  type IncidentDetail,
  isProductionEnvironment,
  listDeploys,
  listIncidentEvents,
  listIncidentNotifications,
  listMembers,
  listOpenIncidents,
  monitorChecks,
  previousIncident,
} from '@octadash/db'
import type { Diagnosis } from '@octadash/uptime/diagnose'
import type { Evidence } from '@octadash/uptime/icmp'
import { SAME_IP_WINDOW_MS } from '@/lib/uptime-board'
import { services } from './context'

/** How much of the monitor's history the chart shows around the failure. */
const BEFORE_MS = 45 * 60_000
const AFTER_MS = 15 * 60_000
/** Deploys this long before an emergency are named on it: one may be related. */
const DEPLOYS_BEFORE_MS = 2 * 60 * 60_000
/** Other emergencies this close in time are "at the same time". */
const SAME_TIME_MS = 60 * 60_000

export type TimelineEntry =
  | { kind: 'firstFailure'; at: Date; reason: string; ms: number | null }
  | { kind: 'opened'; at: Date; failures: number | null; by: string | null }
  | { kind: 'sameIp'; at: Date; product: string; name: string }
  | {
      kind: 'told'
      at: Date
      event: 'open' | 'resolve'
      channels: { name: string; ok: boolean; error: string | null }[]
    }
  | { kind: 'took'; at: Date; name: string; first: boolean; via?: string }
  | { kind: 'note'; at: Date; name: string; body: string; mentioned: string[] }
  | { kind: 'closed'; at: Date; name: string; body: string }
  | { kind: 'resolved'; at: Date }
  | {
      kind: 'paged'
      at: Date
      /** 1 is the first step. */
      step: number
      /** 0 the first time through the policy. */
      round: number
      to: {
        kind: 'person' | 'channel'
        name: string
        schedule: string | null
        ok: boolean
        error: string | null
      }[]
    }
  | { kind: 'escalated'; at: Date; rounds: number; policy: string }
  | { kind: 'action'; at: Date; name: string; action: string; ok: boolean; status: number | null }

export interface SameTime {
  id: string
  product: string
  slug: string
  name: string
  startedAt: Date
  takenBy: string | null
  sameIp: boolean
}

export interface Emergency {
  incident: IncidentDetail
  data: Record<string, unknown>
  checked: (Diagnosis & { at?: string }) | null
  /** A ping and the route from this server, gathered after it went down. */
  evidence: Evidence | null
  checks: CheckPoint[]
  /** Failed checks in a row up to now (or up to the end). */
  failures: number | null
  window: { from: Date; to: Date }
  timeline: TimelineEntry[]
  sameTime: SameTime[]
  /** Everyone in the organization, for mentions. */
  members: { id: string; name: string }[]
  previous: { id: string; startedAt: Date; minutes: number } | null
  /**
   * The product's production deploys that went live in the 2 hours before it
   * began, newest first, and failed ones too: one may be related.
   */
  deploys: DeployRow[]
  /** ClickHouse did not answer: no chart, the rest is there. */
  complete: boolean
}

/** The JSON an escalation event keeps in its body; an empty object when unreadable. */
function jsonBody(body: string | null): Record<string, unknown> {
  try {
    const value = JSON.parse(body ?? '{}')
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

export async function loadEmergency(
  orgId: string,
  id: string,
  now = new Date(),
  /** Products the person may see; null = every product. */
  access: string[] | null = null,
): Promise<Emergency | null> {
  const { db, clickhouse } = services()
  const incident = await getIncident(db, orgId, id)
  if (!incident) return null
  if (access && !access.includes(incident.project_id)) return null
  const data = (incident.data ?? {}) as Record<string, unknown>
  const end = incident.resolved_at ?? now
  const window = {
    from: new Date(incident.started_at.getTime() - BEFORE_MS),
    to: new Date(Math.min(now.getTime(), end.getTime() + AFTER_MS)),
  }

  let complete = true
  const [events, notifications, previous, open, members, checks, deploys] = await Promise.all([
    listIncidentEvents(db, orgId, id),
    listIncidentNotifications(db, orgId, id),
    previousIncident(db, orgId, incident.dedupe_key, incident.started_at),
    listOpenIncidents(db, orgId),
    listMembers(db, orgId),
    incident.monitor_id
      ? monitorChecks(clickhouse, orgId, incident.monitor_id, window.from, window.to).catch(() => {
          complete = false
          return [] as CheckPoint[]
        })
      : Promise.resolve([] as CheckPoint[]),
    listDeploys(db, {
      orgId,
      projectIds: [incident.project_id],
      from: new Date(incident.started_at.getTime() - DEPLOYS_BEFORE_MS),
      to: new Date(incident.started_at.getTime() + 60_000),
      statuses: ['finished', 'failed'],
      limit: 10,
    })
      .then((rows) => rows.filter((d) => isProductionEnvironment(d.environment)).slice(0, 5))
      .catch(() => [] as DeployRow[]),
  ])

  // A monitor younger than the window: start the chart at its first check.
  const first = checks[0]
  if (first && first.at.getTime() - 60_000 > window.from.getTime()) {
    window.from = new Date(first.at.getTime() - 60_000)
  }

  // The run of failures that opened it: from the last pass before it opened.
  const before = checks.filter((c) => c.at <= incident.started_at)
  const lastUp = before.findLast((c) => c.up)
  const run = checks.filter(
    (c) => !c.up && (!lastUp || c.at > lastUp.at) && c.at <= (incident.resolved_at ?? now),
  )
  const firstFailure = run[0]
  const ip = typeof data.ip === 'string' ? data.ip : null

  const sameTime: SameTime[] = open
    .filter(
      // Only emergencies: a signal (a failed deploy, fewer sign-ups) is not down.
      (other) =>
        other.id !== id &&
        other.level === 'emergency' &&
        (!access || access.includes(other.project_id)) &&
        Math.abs(other.started_at.getTime() - incident.started_at.getTime()) <= SAME_TIME_MS,
    )
    .map((other) => {
      const d = (other.data ?? {}) as Record<string, unknown>
      return {
        id: other.id,
        product: other.project_name,
        slug: other.project_slug,
        name: typeof d.name === 'string' ? d.name : other.kind,
        startedAt: other.started_at,
        takenBy: other.acknowledged_by
          ? (members.find((m) => m.userId === other.acknowledged_by)?.name ?? '?')
          : null,
        sameIp: !!ip && d.ip === ip,
      }
    })
    .sort((a, b) => Number(b.sameIp) - Number(a.sameIp) || +a.startedAt - +b.startedAt)

  const timeline: TimelineEntry[] = []
  if (firstFailure && firstFailure.at < incident.started_at) {
    timeline.push({
      kind: 'firstFailure',
      at: firstFailure.at,
      reason: firstFailure.error || `HTTP ${firstFailure.statusCode}`,
      ms: firstFailure.durationMs,
    })
  }
  const openedBy = events.find((e) => e.kind === 'opened')
  timeline.push({
    kind: 'opened',
    at: incident.started_at,
    failures: incident.kind === 'monitor_down' ? 3 : null,
    by: openedBy ? (openedBy.user_name ?? '?') : null,
  })
  for (const other of sameTime) {
    if (other.sameIp && Math.abs(+other.startedAt - +incident.started_at) <= SAME_IP_WINDOW_MS) {
      timeline.push({
        kind: 'sameIp',
        at: other.startedAt,
        product: other.product,
        name: other.name,
      })
    }
  }
  const told = new Map<string, TimelineEntry & { kind: 'told' }>()
  for (const n of notifications) {
    // A daily summary names no incident; mentions and calls show as their own lines.
    if (n.event !== 'open' && n.event !== 'resolve') continue
    // One line per round of messages: the channels told within the same minute.
    const key = `${n.event}:${Math.floor(n.sent_at.getTime() / 60_000)}`
    const entry = told.get(key) ?? { kind: 'told', at: n.sent_at, event: n.event, channels: [] }
    const name = n.user_name
      ? `${n.user_name}: ${n.channel_name ?? 'e-mail'}`
      : (n.channel_name ?? '?')
    entry.channels.push({ name, ok: n.ok, error: n.error })
    told.set(key, entry)
  }
  timeline.push(...told.values())
  let firstTake = true
  for (const e of events) {
    const name = e.user_name ?? '?'
    if (e.kind === 'took') {
      timeline.push({ kind: 'took', at: e.at, name, first: firstTake, via: e.body ?? undefined })
      firstTake = false
    } else if (e.kind === 'note') {
      timeline.push({
        kind: 'note',
        at: e.at,
        name,
        body: e.body ?? '',
        mentioned: (e.mentions ?? []).map(
          (uid) => members.find((m) => m.userId === uid)?.name ?? '?',
        ),
      })
    } else if (e.kind === 'closed') {
      timeline.push({ kind: 'closed', at: e.at, name, body: e.body ?? '' })
    } else if (e.kind === 'paged') {
      const body = jsonBody(e.body) as {
        step?: number
        round?: number
        to?: {
          kind?: string
          name?: string
          schedule?: string | null
          ok?: boolean
          error?: string | null
        }[]
      }
      timeline.push({
        kind: 'paged',
        at: e.at,
        step: (body.step ?? 0) + 1,
        round: body.round ?? 0,
        to: (body.to ?? []).map((to) => ({
          kind: to.kind === 'channel' ? 'channel' : 'person',
          name: to.name ?? '?',
          schedule: to.schedule ?? null,
          ok: to.ok === true,
          error: to.error ?? null,
        })),
      })
    } else if (e.kind === 'action') {
      const body = jsonBody(e.body) as { name?: string; ok?: boolean; status?: number | null }
      timeline.push({
        kind: 'action',
        at: e.at,
        name,
        action: body.name ?? '?',
        ok: body.ok === true,
        status: body.status ?? null,
      })
    } else if (e.kind === 'escalated') {
      const body = jsonBody(e.body) as { rounds?: number; policy?: string }
      timeline.push({
        kind: 'escalated',
        at: e.at,
        rounds: body.rounds ?? 1,
        policy: body.policy ?? '',
      })
    }
  }
  if (incident.resolved_at && !events.some((e) => e.kind === 'closed')) {
    timeline.push({ kind: 'resolved', at: incident.resolved_at })
  }
  timeline.sort((a, b) => a.at.getTime() - b.at.getTime())

  return {
    incident,
    data,
    checked:
      data.checked && typeof data.checked === 'object'
        ? (data.checked as Diagnosis & { at?: string })
        : null,
    evidence:
      data.evidence && typeof data.evidence === 'object' ? (data.evidence as Evidence) : null,
    checks,
    failures: incident.kind === 'monitor_down' && run.length > 0 ? run.length : null,
    window,
    timeline,
    sameTime,
    members: members.map((m) => ({ id: m.userId, name: m.name || m.email })),
    previous: previous
      ? {
          id: previous.id,
          startedAt: previous.started_at,
          minutes: Math.max(
            1,
            Math.round(
              ((previous.resolved_at as Date).getTime() - previous.started_at.getTime()) / 60_000,
            ),
          ),
        }
      : null,
    deploys,
    complete,
  }
}
