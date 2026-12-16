import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'

const HOUR = 3_600_000

export interface LoginFailureHours {
  orgId: string
  projectId: string
  event: string
  /** Failed logins in the last hour. */
  lastHour: number
  /** Failed logins in the 7 days (168 hours) before that hour. */
  week: number
}

/**
 * Failed logins per product: the last hour, and the week before it for the
 * normal. Each product counts its own event (the one it picked).
 */
export async function loginFailureHours(
  client: ClickHouseClient,
  products: { orgId: string; projectId: string; event: string }[],
  at: Date,
): Promise<LoginFailureHours[]> {
  if (products.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project,
        countIf(timestamp >= {hour:DateTime64(3, 'UTC')}) AS last_hour,
        countIf(timestamp < {hour:DateTime64(3, 'UTC')}) AS week
      FROM events
      WHERE org_id IN {orgs:Array(UUID)} AND has({projects:Array(String)}, toString(project_id))
        AND event = {events:Array(String)}[indexOf({projects:Array(String)}, toString(project_id))]
        AND timestamp >= {since:DateTime64(3, 'UTC')} AND timestamp < {at:DateTime64(3, 'UTC')}
      GROUP BY project`,
    query_params: {
      orgs: [...new Set(products.map((p) => p.orgId))],
      projects: products.map((p) => p.projectId),
      events: products.map((p) => p.event),
      at: toClickHouseTime(at),
      hour: toClickHouseTime(new Date(at.getTime() - HOUR)),
      since: toClickHouseTime(new Date(at.getTime() - 169 * HOUR)),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; last_hour: string; week: string }>()
  return products.map((p) => {
    const row = rows.find((r) => r.project === p.projectId)
    return { ...p, lastHour: Number(row?.last_hour ?? 0), week: Number(row?.week ?? 0) }
  })
}

/** Failed logins of some products in the last 24 hours and 7 days, for Security. */
export async function loginFailureTotals(
  client: ClickHouseClient,
  orgId: string,
  products: { projectId: string; event: string }[],
  at: Date,
): Promise<Map<string, { day: number; week: number }>> {
  if (products.length === 0) return new Map()
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project,
        countIf(timestamp >= {day:DateTime64(3, 'UTC')}) AS day, count() AS week
      FROM events
      WHERE org_id = {org:UUID} AND has({projects:Array(String)}, toString(project_id))
        AND event = {events:Array(String)}[indexOf({projects:Array(String)}, toString(project_id))]
        AND timestamp >= {since:DateTime64(3, 'UTC')} AND timestamp < {at:DateTime64(3, 'UTC')}
      GROUP BY project`,
    query_params: {
      org: orgId,
      projects: products.map((p) => p.projectId),
      events: products.map((p) => p.event),
      at: toClickHouseTime(at),
      day: toClickHouseTime(new Date(at.getTime() - 24 * HOUR)),
      since: toClickHouseTime(new Date(at.getTime() - 7 * 24 * HOUR)),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; day: string; week: string }>()
  return new Map(
    products.map((p) => {
      const row = rows.find((r) => r.project === p.projectId)
      return [p.projectId, { day: Number(row?.day ?? 0), week: Number(row?.week ?? 0) }]
    }),
  )
}

/**
 * Event names of some products in the last 30 days that look like a failed
 * login (login, sign in or auth, with fail, error, invalid, denied or wrong),
 * to offer when someone picks the event. Never used without that choice.
 */
export async function loginEventCandidates(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  at: Date,
): Promise<Map<string, string[]>> {
  if (projectIds.length === 0) return new Map()
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, event, count() AS n
      FROM events
      WHERE org_id = {org:UUID} AND has({projects:Array(String)}, toString(project_id))
        AND timestamp >= {since:DateTime64(3, 'UTC')}
        AND match(lower(event), '(log_?in|sign_?in|signin|auth)')
        AND match(lower(event), '(fail|error|invalid|denied|wrong|reject)')
      GROUP BY project, event ORDER BY n DESC LIMIT 5 BY project`,
    query_params: {
      org: orgId,
      projects: projectIds,
      since: toClickHouseTime(new Date(at.getTime() - 30 * 24 * HOUR)),
    },
    format: 'JSONEachRow',
  })
  const found = new Map<string, string[]>()
  for (const row of await result.json<{ project: string; event: string }>())
    found.set(row.project, [...(found.get(row.project) ?? []), row.event])
  return found
}
