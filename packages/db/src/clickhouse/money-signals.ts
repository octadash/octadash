import type { ClickHouseClient } from '@clickhouse/client'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'

/**
 * What the cross diagnoses about money read: charges against page views, and
 * the subscriptions that ended. Money's own pages read `money.ts`.
 */

const DAY_S = 86_400

export interface ChargeTraffic {
  orgId: string
  projectId: string
  /** Charges tried in the last span (paid, refunded or failed). */
  charges: number
  views: number
  /** The same hours of each of the 7 days before, added up. */
  chargesBefore: number
  viewsBefore: number
}

/**
 * For every product that had charges in the same hours of the 7 days before:
 * its charges (any outcome: a failed one still reached the gateway) and page
 * views of the last `spanHours`, and of those hours, for "Visits but no
 * charges".
 */
export async function chargeTraffic(
  client: ClickHouseClient,
  at: Date,
  spanHours: number,
): Promise<ChargeTraffic[]> {
  const span = Math.round(spanHours * 3600)
  const query_params = {
    at: toClickHouseTime(at),
    from: toClickHouseTime(new Date(at.getTime() - (7 * DAY_S + span) * 1000)),
  }
  const windows = (column: string) => `
    toUnixTimestamp({at:DateTime64(3, 'UTC')}) - toUnixTimestamp(${column}) AS ago,
    ago < ${span} AS is_now,
    ago >= ${DAY_S} AND ago % ${DAY_S} < ${span} AS is_usual`
  const charged = await client.query({
    query: `
      WITH ${windows('at')}
      SELECT toString(org_id) AS org, toString(project_id) AS project,
        countIf(is_now) AS now, countIf(is_usual) AS before
      FROM payments FINAL
      WHERE at >= {from:DateTime64(3, 'UTC')} AND at <= {at:DateTime64(3, 'UTC')}
        AND status IN ('paid', 'refunded', 'failed')
        -- The App Store tells its sales a day later and with no hour.
        AND gateway != 'app-store-connect'
      GROUP BY org_id, project_id
      HAVING before > 0`,
    query_params,
    format: 'JSONEachRow',
  })
  const rows = await charged.json<{ org: string; project: string; now: string; before: string }>()
  if (rows.length === 0) return []
  const viewed = await client.query({
    query: `
      WITH ${windows('timestamp')}
      SELECT toString(project_id) AS project, countIf(is_now) AS now, countIf(is_usual) AS before
      FROM events
      WHERE is_bot = 0 AND event IN ('$pageview', '$screen')
        AND project_id IN {projects:Array(UUID)}
        AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp <= {at:DateTime64(3, 'UTC')}
      GROUP BY project_id`,
    query_params: { ...query_params, projects: rows.map((r) => r.project) },
    format: 'JSONEachRow',
  })
  const views = new Map(
    (await viewed.json<{ project: string; now: string; before: string }>()).map((r) => [
      r.project,
      r,
    ]),
  )
  return rows.map((r) => ({
    orgId: r.org,
    projectId: r.project,
    charges: Number(r.now),
    chargesBefore: Number(r.before),
    views: Number(views.get(r.project)?.now ?? 0),
    viewsBefore: Number(views.get(r.project)?.before ?? 0),
  }))
}

export interface EndedSubscription {
  projectId: string
  connectionId: string
  /** The gateway's customer, hashed with its connection (see `customerHash`). */
  customer: string
  canceledAt: Date
  /** Monthly, in minor units of `currency`. */
  mrr: number
  currency: string
}

/**
 * Paid subscriptions that ended in the period, the customer's choice or not
 * known (a failed payment ending one is left out: errors did not make anyone
 * leave there). Trials never paid, so they are left out too.
 */
export async function endedSubscriptions(
  client: ClickHouseClient,
  scope: { orgId: string; projectIds: string[]; from: Date; to: Date },
): Promise<EndedSubscription[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, toString(connection_id) AS connection, customer,
        canceled_at, mrr, currency
      FROM subscriptions FINAL
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND canceled_at >= {from:DateTime64(3, 'UTC')} AND canceled_at < {to:DateTime64(3, 'UTC')}
        AND started_at < canceled_at AND status != 'trialing'
        AND end_reason != 'involuntary' AND customer != ''`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    connection: string
    customer: string
    canceled_at: string
    mrr: string
    currency: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    connectionId: r.connection,
    customer: r.customer,
    canceledAt: new Date(r.canceled_at),
    mrr: Number(r.mrr),
    currency: r.currency,
  }))
}
