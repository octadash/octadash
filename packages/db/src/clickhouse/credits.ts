import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'
import type { MoneyScope } from './money'

/**
 * Credits (credit packs, prepaid usage), from what the apps report on their
 * events: `$credits_used` (spent by this event), `$credits_added` (bought or
 * given) and `$credits_left` (the balance after it, as the app counts it).
 * The app is the source of truth for the balance: Octadash keeps the last
 * `$credits_left` it saw for each holder, so an old event leaving the
 * retention does not change it. A holder is the event's `$customer`, else the
 * person.
 */

const IN_SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}`

const num = (name: string) => `JSONExtract(properties, '${name}', 'Nullable(Float64)')`
const USED = num('$credits_used')
const ADDED = num('$credits_added')
const LEFT = num('$credits_left')
const CUSTOMER = `JSONExtractString(properties, '$customer')`
/** `$customer` when the event names one, else the person (already a hash). */
const HOLDER = `if(${CUSTOMER} != '', ${CUSTOMER}, distinct_id)`
/** A plain substring check first: much cheaper than parsing every event's JSON. */
const HAS_CREDITS = `position(properties, '"$credits_') > 0`

/** How far back a balance is looked for: a holder silent for a year is not counted. */
export const CREDIT_BALANCE_DAYS = 365

/** Days of use a holder's balance is compared with, for "running low". */
export const CREDIT_PACE_DAYS = 30

export interface CreditTotals {
  projectId: string
  /** Spent in the period. */
  used: number
  /** Bought or given in the period. */
  added: number
  /** Holders who spent in the period. */
  spenders: number
  /** The last balance of every holder, summed: credits sold and not spent yet. */
  left: number
  /** Holders with a balance. */
  holders: number
  /** Holders at zero (or below) who spent in the last 30 days. */
  out: number
  /** Holders whose balance is less than what they spent in the last 30 days. */
  low: number
}

export interface CreditHolder {
  projectId: string
  /** The `$customer`, or '' for a person (people are not named). */
  customer: string
  used: number
  /** Last balance reported; null when the app never sent `$credits_left`. */
  left: number | null
  /** Spent in the last 30 days. */
  recent: number
}

interface HolderRow {
  project_id: string
  customer: string
  used: number
  balance: number | null
  recent: number
}

/**
 * Credits used and added in the period, the balance now and who is out or
 * running low, per product; and the holders who spent most in the period.
 */
export async function creditStats(
  client: ClickHouseClient,
  scope: MoneyScope,
  now: Date,
  top = 10,
): Promise<{ totals: CreditTotals[]; holders: CreditHolder[] }> {
  if (scope.projectIds.length === 0) return { totals: [], holders: [] }
  const params = {
    org: scope.orgId,
    projects: scope.projectIds,
    from: toClickHouseTime(scope.from),
    to: toClickHouseTime(scope.to),
    recent: toClickHouseTime(new Date(now.getTime() - CREDIT_PACE_DAYS * 86_400_000)),
    since: toClickHouseTime(
      new Date(Math.min(scope.from.getTime(), now.getTime() - CREDIT_BALANCE_DAYS * 86_400_000)),
    ),
    now: toClickHouseTime(now),
    top,
  }
  const PER_HOLDER = `
    SELECT
      project_id,
      ${HOLDER} AS holder,
      any(${CUSTOMER}) AS customer,
      sumIf(ifNull(${USED}, 0), timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}) AS used,
      sumIf(ifNull(${ADDED}, 0), timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}) AS added,
      sumIf(ifNull(${USED}, 0), timestamp >= {recent:DateTime64(3, 'UTC')} AND timestamp < {now:DateTime64(3, 'UTC')}) AS recent,
      argMaxIf(${LEFT}, timestamp, ${LEFT} IS NOT NULL) AS balance
    FROM events
    WHERE ${IN_SCOPE} AND ${HAS_CREDITS}
      AND timestamp >= {since:DateTime64(3, 'UTC')} AND timestamp < {now:DateTime64(3, 'UTC')}
    GROUP BY project_id, holder`
  // One read of the events: each holder's row carries its product's totals
  // (window sums), and only the top spenders and one row per product come back.
  const result = await client.query({
    query: `
      SELECT * FROM (
        SELECT
          project_id, customer, used, balance, recent,
          sum(used) OVER product AS total_used,
          sum(added) OVER product AS total_added,
          countIf(used > 0) OVER product AS spenders,
          sum(ifNull(balance, 0)) OVER product AS total_left,
          countIf(ifNull(balance, 0) > 0) OVER product AS holders,
          countIf(balance IS NOT NULL AND balance <= 0 AND recent > 0) OVER product AS out,
          countIf(balance IS NOT NULL AND balance > 0 AND balance < recent) OVER product AS low,
          row_number() OVER (PARTITION BY project_id ORDER BY used DESC, customer) AS in_product,
          row_number() OVER (ORDER BY used > 0 DESC, used DESC, customer) AS overall
        FROM (${PER_HOLDER})
        WINDOW product AS (PARTITION BY project_id)
      )
      WHERE in_product = 1 OR (overall <= {top:UInt32} AND used > 0)
      ORDER BY overall`,
    query_params: params,
    format: 'JSONEachRow',
  })
  const rows = await result.json<
    HolderRow & {
      total_used: number
      total_added: number
      spenders: string
      total_left: number
      holders: string
      out: string
      low: string
      in_product: string
      overall: string
    }
  >()
  const totalRows = rows.filter((r) => Number(r.in_product) === 1)
  const holderRows = rows.filter((r) => Number(r.overall) <= top && Number(r.used) > 0)
  return {
    totals: totalRows.map((r) => ({
      projectId: r.project_id,
      used: Number(r.total_used),
      added: Number(r.total_added),
      spenders: Number(r.spenders),
      left: Number(r.total_left),
      holders: Number(r.holders),
      out: Number(r.out),
      low: Number(r.low),
    })),
    holders: holderRows.map((r) => ({
      projectId: r.project_id,
      customer: r.customer,
      used: Number(r.used),
      left: r.balance === null ? null : Number(r.balance),
      recent: Number(r.recent),
    })),
  }
}
