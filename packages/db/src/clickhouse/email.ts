import type { ClickHouseClient } from '@clickhouse/client'
import { type Bucket, bucketSql, ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'

/**
 * E-mail events (see the email_events migration). A product's e-mail is the
 * events of its senders, so every read takes the senders, not a product id:
 * a sender given to another product moves its history with it.
 */

export interface EmailEventRow {
  org_id: string
  connection_id: string
  provider: string
  key: string
  message_id: string
  type: string
  at: string
  received_at: string
  sender: string
  from_address: string
  recipient_domain: string
  recipient_hash: string
  subject: string
  tag: string
  bounce: string
  detail: string
  body: string
}

export async function insertEmailEvents(client: ClickHouseClient, rows: EmailEventRow[]) {
  if (rows.length === 0) return
  await client.insert({ table: 'email_events', values: rows, format: 'JSONEachRow' })
}

/** One sender of one connection. */
export interface EmailSenderKey {
  connectionId: string
  sender: string
}

interface Scope {
  orgId: string
  senders: EmailSenderKey[]
  from: Date
  to: Date
}

/** The WHERE of a scope, and its parameters. */
function where(scope: Scope) {
  return {
    sql: `org_id = {org:UUID}
      AND concat(toString(connection_id), '|', sender) IN {senders:Array(String)}
      AND at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')}`,
    params: {
      org: scope.orgId,
      senders: scope.senders.map((s) => `${s.connectionId}|${s.sender}`),
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
    },
  }
}

/** Counts of a period. `sent` is null when no provider of the scope reports sends (Postmark). */
export interface EmailTotals {
  sent: number | null
  delivered: number
  delayed: number
  bounced: number
  hardBounced: number
  complained: number
  unsubscribed: number
  failed: number
  suppressed: number
  opened: number
  clicked: number
  /** What the rates divide by: sends, or deliveries plus bounces where sends are not reported. */
  base: number
}

const COUNTS = `
  countIf(type = 'sent') AS sent,
  countIf(type = 'delivered') AS delivered,
  uniqExactIf(message_id, type = 'delayed') AS delayed,
  countIf(type = 'bounced') AS bounced,
  countIf(type = 'bounced' AND bounce = 'hard') AS hard,
  countIf(type = 'complained') AS complained,
  countIf(type = 'unsubscribed') AS unsubscribed,
  countIf(type = 'failed') AS failed,
  countIf(type = 'suppressed') AS suppressed,
  uniqExactIf(message_id, type = 'opened') AS opened,
  uniqExactIf(message_id, type = 'clicked') AS clicked,
  countIf(type = 'sent' OR provider = 'postmark' AND type IN ('delivered', 'bounced')) AS base,
  countIf(provider != 'postmark') AS reports_sent`

interface CountRow {
  sent: string
  delivered: string
  delayed: string
  bounced: string
  hard: string
  complained: string
  unsubscribed: string
  failed: string
  suppressed: string
  opened: string
  clicked: string
  base: string
  reports_sent: string
}

function totalsOf(r: CountRow | undefined): EmailTotals {
  const n = (v: string | undefined) => Number(v ?? 0)
  return {
    sent: n(r?.reports_sent) > 0 ? n(r?.sent) : null,
    delivered: n(r?.delivered),
    delayed: n(r?.delayed),
    bounced: n(r?.bounced),
    hardBounced: n(r?.hard),
    complained: n(r?.complained),
    unsubscribed: n(r?.unsubscribed),
    failed: n(r?.failed),
    suppressed: n(r?.suppressed),
    opened: n(r?.opened),
    clicked: n(r?.clicked),
    base: n(r?.base),
  }
}

export async function emailTotals(client: ClickHouseClient, scope: Scope): Promise<EmailTotals> {
  if (scope.senders.length === 0) return totalsOf(undefined)
  const w = where(scope)
  const result = await client.query({
    query: `SELECT ${COUNTS} FROM email_events FINAL WHERE ${w.sql}`,
    query_params: w.params,
    format: 'JSONEachRow',
  })
  return totalsOf((await result.json<CountRow>())[0])
}

export interface EmailBucket {
  at: Date
  sent: number
  delivered: number
  bounced: number
  complained: number
  failed: number
}

/** Sends, deliveries and problems per hour or day, in the period's time zone. */
export async function emailSeries(
  client: ClickHouseClient,
  scope: Scope & { timeZone?: string; bucket: Bucket },
): Promise<EmailBucket[]> {
  if (scope.senders.length === 0) return []
  const w = where(scope)
  const { start, step } = bucketSql(scope.bucket)
  const result = await client.query({
    query: `
      SELECT ${start}(toDateTime(at, 'UTC'), {tz:String}) AS bucket,
        countIf(type = 'sent') AS sent,
        countIf(type = 'delivered') AS delivered,
        countIf(type = 'bounced') AS bounced,
        countIf(type = 'complained') AS complained,
        countIf(type = 'failed') AS failed
      FROM email_events FINAL
      WHERE ${w.sql}
      GROUP BY bucket
      ORDER BY bucket
      WITH FILL
        FROM ${start}(toDateTime({from:DateTime64(3, 'UTC')}, 'UTC'), {tz:String})
        TO toDateTime({to:DateTime64(3, 'UTC')}, 'UTC')
        STEP ${step}`,
    query_params: { ...w.params, tz: scope.timeZone ?? 'UTC' },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    at: new Date(r.bucket ?? 0),
    sent: Number(r.sent),
    delivered: Number(r.delivered),
    bounced: Number(r.bounced),
    complained: Number(r.complained),
    failed: Number(r.failed),
  }))
}

export interface EmailTagRow extends EmailTotals {
  /** '' for e-mails sent without a tag. */
  tag: string
  lastDeliveredAt: Date | null
  lastProblemAt: Date | null
}

/** Each kind of e-mail (its tag): what was sent and what failed, and when the last arrived. */
export async function emailByTag(client: ClickHouseClient, scope: Scope): Promise<EmailTagRow[]> {
  if (scope.senders.length === 0) return []
  const w = where(scope)
  const result = await client.query({
    query: `
      SELECT tag, ${COUNTS},
        maxIf(at, type = 'delivered') AS last_delivered,
        maxIf(at, type IN ('bounced', 'complained', 'failed')) AS last_problem
      FROM email_events FINAL
      WHERE ${w.sql}
      GROUP BY tag
      ORDER BY base DESC, delivered DESC
      LIMIT 100`,
    query_params: w.params,
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<
    CountRow & { tag: string; last_delivered: string; last_problem: string }
  >()
  const time = (v: string) => {
    const d = new Date(v)
    return Number.isNaN(d.getTime()) || d.getTime() <= 0 ? null : d
  }
  return rows.map((r) => ({
    ...totalsOf(r),
    tag: r.tag,
    lastDeliveredAt: time(r.last_delivered),
    lastProblemAt: time(r.last_problem),
  }))
}

export interface EmailProblem {
  at: Date
  type: 'bounced' | 'complained' | 'failed' | 'suppressed' | 'delayed'
  bounce: string
  tag: string
  subject: string
  recipientDomain: string
  detail: string
  connectionId: string
  sender: string
}

/** The last bounces, complaints, failures and suppressions, newest first. */
export async function emailProblems(
  client: ClickHouseClient,
  scope: Scope & { limit?: number },
): Promise<EmailProblem[]> {
  if (scope.senders.length === 0) return []
  const w = where(scope)
  const result = await client.query({
    query: `
      SELECT at, type, bounce, tag, subject, recipient_domain, detail,
        toString(connection_id) AS connection_id, sender
      FROM email_events FINAL
      WHERE ${w.sql} AND type IN ('bounced', 'complained', 'failed', 'suppressed')
      ORDER BY at DESC
      LIMIT {limit:UInt32}`,
    query_params: { ...w.params, limit: Math.min(scope.limit ?? 50, 500) },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    at: new Date(r.at ?? 0),
    type: r.type as EmailProblem['type'],
    bounce: r.bounce ?? '',
    tag: r.tag ?? '',
    subject: r.subject ?? '',
    recipientDomain: r.recipient_domain ?? '',
    detail: r.detail ?? '',
    connectionId: r.connection_id ?? '',
    sender: r.sender ?? '',
  }))
}

/** Where bounces go: the recipients' mail domains with the most problems. */
export async function emailProblemDomains(
  client: ClickHouseClient,
  scope: Scope,
): Promise<{ domain: string; base: number; problems: number }[]> {
  if (scope.senders.length === 0) return []
  const w = where(scope)
  const result = await client.query({
    query: `
      SELECT recipient_domain AS domain,
        countIf(type = 'sent' OR provider = 'postmark' AND type IN ('delivered', 'bounced')) AS base,
        countIf(type IN ('bounced', 'complained', 'failed')) AS problems
      FROM email_events FINAL
      WHERE ${w.sql} AND recipient_domain != ''
      GROUP BY domain
      HAVING problems > 0
      ORDER BY problems DESC, domain
      LIMIT 10`,
    query_params: w.params,
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    domain: r.domain ?? '',
    base: Number(r.base),
    problems: Number(r.problems),
  }))
}

/** Per sender, the counts of a window: what the bounce and complaint signal reads. */
export async function emailWindowBySender(
  client: ClickHouseClient,
  from: Date,
  to: Date,
): Promise<
  (EmailTotals & { orgId: string; connectionId: string; sender: string; tags: string[] })[]
> {
  const result = await client.query({
    query: `
      SELECT toString(org_id) AS org, toString(connection_id) AS connection, sender, ${COUNTS},
        topKIf(3)(tag, type IN ('bounced', 'complained') AND tag != '') AS tags
      FROM email_events FINAL
      WHERE at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')}
      GROUP BY org, connection, sender`,
    query_params: { from: toClickHouseTime(from), to: toClickHouseTime(to) },
    format: 'JSONEachRow',
  })
  const rows = await result.json<
    CountRow & { org: string; connection: string; sender: string; tags: string[] }
  >()
  return rows.map((r) => ({
    ...totalsOf(r),
    orgId: r.org,
    connectionId: r.connection,
    sender: r.sender,
    tags: r.tags ?? [],
  }))
}

/** Per sender, the e-mails that let people in, for the e-mail and onboarding signal. */
export interface EmailAccessRow {
  orgId: string
  connectionId: string
  sender: string
  /** Last 24 hours: sent (Postmark: delivered plus bounced), delivered, hard bounces. */
  base: number
  delivered: number
  hardBounced: number
  /** Delivered in the 7 days before the last 24 hours: what is usual. */
  weekDelivered: number
}

/**
 * The e-mails whose tag matches `pattern` (welcome, password, invite...)
 * of every sender, all organizations at once: the last 24 hours before `at`
 * and the 7 days before them.
 */
export async function emailAccessBySender(
  client: ClickHouseClient,
  at: Date,
  pattern: string,
): Promise<EmailAccessRow[]> {
  const day = new Date(at.getTime() - 86_400_000)
  const week = new Date(at.getTime() - 8 * 86_400_000)
  const result = await client.query({
    query: `
      SELECT toString(org_id) AS org, toString(connection_id) AS connection, sender,
        countIf(at >= {day:DateTime64(3, 'UTC')}
          AND (type = 'sent' OR provider = 'postmark' AND type IN ('delivered', 'bounced'))) AS base,
        countIf(at >= {day:DateTime64(3, 'UTC')} AND type = 'delivered') AS delivered,
        countIf(at >= {day:DateTime64(3, 'UTC')} AND type = 'bounced' AND bounce = 'hard') AS hard,
        countIf(at < {day:DateTime64(3, 'UTC')} AND type = 'delivered') AS week_delivered
      FROM email_events FINAL
      WHERE at >= {week:DateTime64(3, 'UTC')} AND at < {at:DateTime64(3, 'UTC')}
        AND tag != '' AND match(tag, {pattern:String})
      GROUP BY org, connection, sender`,
    query_params: {
      at: toClickHouseTime(at),
      day: toClickHouseTime(day),
      week: toClickHouseTime(week),
      pattern: `(?i)${pattern}`,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    orgId: r.org ?? '',
    connectionId: r.connection ?? '',
    sender: r.sender ?? '',
    base: Number(r.base),
    delivered: Number(r.delivered),
    hardBounced: Number(r.hard),
    weekDelivered: Number(r.week_delivered),
  }))
}
