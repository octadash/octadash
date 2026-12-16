import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'

/**
 * Accounts: the customers a product names with `$customer` (a company, a
 * workspace, the gateway's customer id), read from the events, errors and
 * PostHog groups that name them. Cost, revenue and margin per account come
 * from Costs; this file reads what the account did and what broke for it.
 *
 * An event names its account with `$customer` (the ingest copies it from
 * PostHog's `$groups` when the app sent only that). An error names it with the
 * tag `customer` (or `octadash.customer`). Bots are left out.
 */

export interface AccountScope {
  orgId: string
  projectIds: string[]
  from: Date
  to: Date
  /** IANA zone that days follow. Default UTC. */
  timeZone?: string
}

const PERSON = `if(distinct_id != '', distinct_id, visitor_id)`
/** The account of an event. */
export const EVENT_ACCOUNT = `JSONExtractString(properties, '$customer')`
/** The account of an error: the `customer` tag, else `octadash.customer`. */
export const ERROR_ACCOUNT = `if(JSONExtractString(tags, 'customer') != '',
  JSONExtractString(tags, 'customer'), JSONExtractString(tags, 'octadash.customer'))`
const IN_SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`

const params = (scope: AccountScope) => ({
  org: scope.orgId,
  projects: scope.projectIds,
  from: toClickHouseTime(scope.from),
  to: toClickHouseTime(scope.to),
  tz: scope.timeZone ?? 'UTC',
})

/** What one account did in a period. */
export interface AccountActivity {
  projectId: string
  account: string
  events: number
  people: number
  errors: number
  /** Issues with at least one error of the account. */
  issues: number
  /** The last event or error of the account in the period; null when none. */
  lastSeen: Date | null
}

const timeOf = (value: string) =>
  value && !value.startsWith('1970') ? new Date(`${value.replace(' ', 'T')}Z`) : null

/**
 * Every account named in the period with its events, people, errors and the
 * last time it was seen, the busiest first. `limit` caps the list; the
 * totals of the accounts left out are not returned.
 */
export async function accountActivity(
  client: ClickHouseClient,
  scope: AccountScope,
  limit = 1000,
): Promise<AccountActivity[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT project, account,
        sum(events) AS events, sum(people) AS people, sum(errors) AS errors,
        sum(issues) AS issues, toString(max(last)) AS last_seen
      FROM (
        SELECT toString(project_id) AS project, ${EVENT_ACCOUNT} AS account,
          count() AS events, uniq(${PERSON}) AS people, 0 AS errors, 0 AS issues,
          max(timestamp) AS last
        FROM events
        WHERE ${IN_SCOPE} AND is_bot = 0 AND account != ''
        GROUP BY project, account
        UNION ALL
        SELECT toString(project_id) AS project, ${ERROR_ACCOUNT} AS account,
          0 AS events, 0 AS people, count() AS errors, uniq(issue_id) AS issues,
          max(timestamp) AS last
        FROM errors
        WHERE ${IN_SCOPE} AND account != ''
        GROUP BY project, account
      )
      GROUP BY project, account
      ORDER BY events DESC, errors DESC, account
      LIMIT {limit:UInt32}`,
    query_params: { ...params(scope), limit },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    account: string
    events: string
    people: string
    errors: string
    issues: string
    last_seen: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    account: r.account,
    events: Number(r.events),
    people: Number(r.people),
    errors: Number(r.errors),
    issues: Number(r.issues),
    lastSeen: timeOf(r.last_seen),
  }))
}

/**
 * The last event of each account since `since`, for inactive accounts: an
 * account seen in the window but not in its last days went quiet.
 */
export async function accountLastSeen(
  client: ClickHouseClient,
  scope: Omit<AccountScope, 'timeZone'>,
): Promise<Map<string, Date>> {
  if (scope.projectIds.length === 0) return new Map()
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, ${EVENT_ACCOUNT} AS account,
        toString(max(timestamp)) AS last_seen
      FROM events
      WHERE ${IN_SCOPE} AND is_bot = 0 AND account != ''
      GROUP BY project, account`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; account: string; last_seen: string }>()
  const out = new Map<string, Date>()
  for (const r of rows) {
    const at = timeOf(r.last_seen)
    if (at) out.set(`${r.project}:${r.account}`, at)
  }
  return out
}

/**
 * The names PostHog's `$groupidentify` gave each account (`$group_set.name`),
 * kept in `received`: an app that uses PostHog groups names its accounts
 * there instead of with `$customer_name`.
 */
export async function groupNames(
  client: ClickHouseClient,
  scope: Omit<AccountScope, 'timeZone'>,
): Promise<Map<string, string>> {
  if (scope.projectIds.length === 0) return new Map()
  const result = await client.query({
    query: `SELECT toString(project_id) AS project,
        JSONExtractString(payload, 'body', 'properties', '$group_key') AS account,
        argMax(JSONExtractString(payload, 'body', 'properties', '$group_set', 'name'), timestamp) AS name
      FROM received
      WHERE ${IN_SCOPE} AND kind = 'posthog.$groupidentify'
      GROUP BY project, account
      HAVING account != '' AND name != ''`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; account: string; name: string }>()
  return new Map(rows.map((r) => [`${r.project}:${r.account}`, r.name]))
}

export interface AccountDay {
  /** "2026-12-16" in the scope's zone. */
  day: string
  events: number
  people: number
  errors: number
}

export interface AccountEvent {
  event: string
  count: number
  people: number
  last: Date | null
}

export interface AccountIssue {
  issueId: string
  count: number
  last: Date | null
}

export interface AccountDetail {
  /** People in the whole period (not the sum of the days'). */
  people: number
  days: AccountDay[]
  /** The account's events by name, the most first; page views included. */
  events: AccountEvent[]
  /** The issues that hit the account, the most first. */
  issues: AccountIssue[]
}

/** One account of one product in the period: day by day, its events and its errors. */
export async function accountDetail(
  client: ClickHouseClient,
  scope: AccountScope,
  account: string,
): Promise<AccountDetail> {
  if (scope.projectIds.length === 0) return { people: 0, days: [], events: [], issues: [] }
  const query = { ...params(scope), account }
  const [people, days, events, issues] = await Promise.all([
    client.query({
      query: `SELECT uniq(${PERSON}) AS people FROM events
        WHERE ${IN_SCOPE} AND is_bot = 0 AND ${EVENT_ACCOUNT} = {account:String}`,
      query_params: query,
      format: 'JSONEachRow',
    }),
    client.query({
      query: `SELECT day, sum(events) AS events, sum(people) AS people, sum(errors) AS errors
        FROM (
          SELECT toString(toDate(timestamp, {tz:String})) AS day,
            count() AS events, uniq(${PERSON}) AS people, 0 AS errors
          FROM events
          WHERE ${IN_SCOPE} AND is_bot = 0 AND ${EVENT_ACCOUNT} = {account:String}
          GROUP BY day
          UNION ALL
          SELECT toString(toDate(timestamp, {tz:String})) AS day, 0, 0, count()
          FROM errors
          WHERE ${IN_SCOPE} AND ${ERROR_ACCOUNT} = {account:String}
          GROUP BY day
        )
        GROUP BY day ORDER BY day`,
      query_params: query,
      format: 'JSONEachRow',
    }),
    client.query({
      query: `SELECT event, count() AS count, uniq(${PERSON}) AS people,
          toString(max(timestamp)) AS last
        FROM events
        WHERE ${IN_SCOPE} AND is_bot = 0 AND ${EVENT_ACCOUNT} = {account:String}
        GROUP BY event ORDER BY count DESC, event LIMIT 50`,
      query_params: query,
      format: 'JSONEachRow',
    }),
    client.query({
      query: `SELECT toString(issue_id) AS issue, count() AS count,
          toString(max(timestamp)) AS last
        FROM errors
        WHERE ${IN_SCOPE} AND ${ERROR_ACCOUNT} = {account:String}
        GROUP BY issue ORDER BY count DESC, issue LIMIT 50`,
      query_params: query,
      format: 'JSONEachRow',
    }),
  ])
  const [total] = await people.json<{ people: string }>()
  const dayRows = await days.json<{ day: string; events: string; people: string; errors: string }>()
  const eventRows = await events.json<{
    event: string
    count: string
    people: string
    last: string
  }>()
  const issueRows = await issues.json<{ issue: string; count: string; last: string }>()
  return {
    people: Number(total?.people ?? 0),
    days: dayRows.map((r) => ({
      day: r.day,
      events: Number(r.events),
      people: Number(r.people),
      errors: Number(r.errors),
    })),
    events: eventRows.map((r) => ({
      event: r.event,
      count: Number(r.count),
      people: Number(r.people),
      last: timeOf(r.last),
    })),
    issues: issueRows.map((r) => ({
      issueId: r.issue,
      count: Number(r.count),
      last: timeOf(r.last),
    })),
  }
}

/** One customer an issue hit in a period. */
export interface IssueAccount {
  issueId: string
  projectId: string
  account: string
  events: number
}

/**
 * The customers each issue hit in the period (the `customer` tag), the most
 * hit first, at most `perIssue` per issue. With `issueIds`, only those issues.
 */
export async function issueAccounts(
  client: ClickHouseClient,
  scope: Omit<AccountScope, 'timeZone'>,
  issueIds: string[] | null = null,
  perIssue = 100,
): Promise<IssueAccount[]> {
  if (scope.projectIds.length === 0 || issueIds?.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(issue_id) AS issue, toString(project_id) AS project,
        ${ERROR_ACCOUNT} AS account, count() AS events
      FROM errors
      WHERE ${IN_SCOPE} AND account != ''
        AND (empty({issues:Array(String)}) OR toString(issue_id) IN {issues:Array(String)})
      GROUP BY issue, project, account
      ORDER BY events DESC, account
      LIMIT {perIssue:UInt32} BY issue`,
    query_params: { ...params(scope), issues: issueIds ?? [], perIssue },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    issue: string
    project: string
    account: string
    events: string
  }>()
  return rows.map((r) => ({
    issueId: r.issue,
    projectId: r.project,
    account: r.account,
    events: Number(r.events),
  }))
}
