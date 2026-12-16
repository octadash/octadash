import { personId } from '@octadash/core'
import type { ClickHouseClient } from './client'
import { customerHash } from './money'

/**
 * Person profiles (see migration 0025): what an app said about each person, for
 * products that keep profiles. Rows are merged when read: `$set` values from
 * the newest row that has the key, `$set_once` values from the oldest, and a
 * set value wins over a set-once one.
 */

/** A row the ingest queues for `person_updates`. Values are JSON text. */
export interface PersonUpdateRow {
  org_id: string
  project_id: string
  person: string
  app_id: string
  at: string
  first_at: string
  set: Record<string, string>
  set_once: Record<string, string>
  retention_days?: number
}

export async function insertPersonUpdates(
  client: ClickHouseClient,
  rows: PersonUpdateRow[],
  token?: string,
) {
  if (rows.length === 0) return
  await client.insert({
    table: 'person_updates',
    values: rows,
    format: 'JSONEachRow',
    clickhouse_settings: token ? { insert_deduplication_token: token } : {},
  })
}

/** Deletes every profile of a product, when it stops keeping them. Runs in the background. */
export async function erasePersonProfiles(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
) {
  await client.command({
    query:
      'ALTER TABLE person_updates DELETE WHERE org_id = {org:UUID} AND project_id = {project:UUID}',
    query_params: { org: orgId, project: projectId },
  })
}

const SCOPE = 'org_id = {org:UUID} AND project_id = {project:UUID}'
const HEX32 = /^[0-9a-f]{32}$/

/** One line of a list of people. */
export interface PersonSummary {
  /** The hash that names the person in Octadash (links, timeline). */
  person: string
  /** The id the app uses; null when it looked like an e-mail or a document. */
  appId: string | null
  /** The `name` property, when the app sets one. */
  name: string | null
  firstSeen: string
  lastSeen: string
}

/** A JSON value kept as text, back as what it was; plain text stays text. */
function parsed(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

const SUMMARY = `
  person,
  argMaxIf(app_id, at, app_id != '') AS app_id,
  coalesce(
    nullIf(argMaxIf(set['name'], at, mapContains(set, 'name')), ''),
    nullIf(argMinIf(set_once['name'], at, mapContains(set_once, 'name')), '')
  ) AS name,
  toString(min(first_at)) AS first_seen,
  toString(max(at)) AS last_seen`

interface SummaryRow {
  person: string
  app_id: string
  name: string | null
  first_seen: string
  last_seen: string
}

const toSummary = (r: SummaryRow): PersonSummary => {
  const name = r.name ? parsed(r.name) : null
  return {
    person: r.person,
    appId: r.app_id || null,
    name: typeof name === 'string' && name ? name : null,
    firstSeen: `${r.first_seen.replace(' ', 'T')}Z`,
    lastSeen: `${r.last_seen.replace(' ', 'T')}Z`,
  }
}

/**
 * People of a product, last seen first. With a query: the person whose app id
 * is exactly it (found by its hash even when only the hash was kept), ids
 * that contain it, and people with a property value that contains it.
 */
export async function searchPeople(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  query = '',
  limit = 50,
): Promise<PersonSummary[]> {
  const q = query.trim().slice(0, 200)
  const result = await client.query({
    query: `
      SELECT ${SUMMARY}
      FROM person_updates
      WHERE ${SCOPE}
        ${
          q
            ? `AND person IN (
          SELECT person FROM person_updates
          WHERE ${SCOPE} AND (
            person IN ({hash:String}, {raw:String})
            OR positionCaseInsensitive(app_id, {q:String}) > 0
            OR arrayExists(v -> positionCaseInsensitive(v, {q:String}) > 0,
              arrayConcat(mapValues(set), mapValues(set_once)))
          )
        )`
            : ''
        }
      GROUP BY person
      ORDER BY max(at) DESC
      LIMIT {limit:UInt32}`,
    query_params: {
      org: orgId,
      project: projectId,
      q,
      hash: personId(projectId, q),
      raw: HEX32.test(q) ? q : '',
      limit: Math.min(Math.max(limit, 1), 200),
    },
    format: 'JSONEachRow',
  })
  return (await result.json<SummaryRow>()).map(toSummary)
}

/** People seen in a product (with a profile kept), for the area's header. */
export async function countPeople(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
): Promise<number> {
  const result = await client.query({
    query: `SELECT uniqExact(person) AS n FROM person_updates WHERE ${SCOPE}`,
    query_params: { org: orgId, project: projectId },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ n: string }>()
  return Number(row?.n ?? 0)
}

export interface PersonProfile extends PersonSummary {
  /** Merged properties, values as the app sent them. */
  properties: Record<string, unknown>
}

/**
 * One person's profile, by the app's id or by Octadash's hash for them.
 * Undefined when the product has no profile rows for them.
 */
export async function personProfile(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  idOrHash: string,
): Promise<PersonProfile | undefined> {
  const sent = idOrHash.trim()
  if (!sent) return undefined
  const candidates = [personId(projectId, sent), ...(HEX32.test(sent) ? [sent] : [])]
  const summary = await client.query({
    query: `SELECT ${SUMMARY} FROM person_updates
      WHERE ${SCOPE} AND person IN {people:Array(String)}
      GROUP BY person ORDER BY max(at) DESC LIMIT 1`,
    query_params: { org: orgId, project: projectId, people: candidates },
    format: 'JSONEachRow',
  })
  const [row] = await summary.json<SummaryRow>()
  if (!row) return undefined
  // Only rows that set something; the ingest writes few per person.
  const updates = await client.query({
    query: `SELECT set, set_once FROM person_updates
      WHERE ${SCOPE} AND person = {person:String} AND (length(set) > 0 OR length(set_once) > 0)
      ORDER BY at`,
    query_params: { org: orgId, project: projectId, person: row.person },
    format: 'JSONEachRow',
  })
  const once: Record<string, unknown> = {}
  const set: Record<string, unknown> = {}
  for (const u of await updates.json<{
    set: Record<string, string>
    set_once: Record<string, string>
  }>()) {
    for (const [k, v] of Object.entries(u.set_once)) if (!(k in once)) once[k] = parsed(v)
    for (const [k, v] of Object.entries(u.set)) set[k] = parsed(v)
  }
  return { ...toSummary(row), properties: { ...once, ...set } }
}

/** One thing that happened to a person: an event, an error or a payment. */
export type TimelineItem =
  | { kind: 'event'; at: string; event: string; path: string }
  | { kind: 'error'; at: string; issueId: string; type: string; message: string }
  | {
      kind: 'payment'
      at: string
      gateway: string
      status: string
      amount: number
      currency: string
    }

const iso = (t: string) => `${t.replace(' ', 'T')}Z`

/**
 * What happened to a person in a product, newest first: their events, their
 * errors (Errors keeps the app's id, or the hash when it looked personal) and
 * their payments (the customers their events named with `$customer`, and
 * their own id, hashed with each gateway account the product was paid through).
 */
export async function personTimeline(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  person: { hash: string; appId: string | null },
  limit = 100,
): Promise<TimelineItem[]> {
  const params = { org: orgId, project: projectId, hash: person.hash, limit }
  const [events, errors, customers, connections] = await Promise.all([
    client
      .query({
        query: `SELECT toString(timestamp) AS at, event, path FROM events
          WHERE ${SCOPE} AND distinct_id = {hash:String} AND event NOT IN ('$web_vitals', '$autocapture', '$rageclick', '$dead_click')
          ORDER BY timestamp DESC LIMIT {limit:UInt32}`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ at: string; event: string; path: string }>()),
    client
      .query({
        query: `SELECT toString(timestamp) AS at, toString(issue_id) AS issue_id, type,
            substring(value, 1, 300) AS message
          FROM errors
          WHERE ${SCOPE} AND person IN ({id:String}, concat('h:', {hash:String}))
          ORDER BY timestamp DESC LIMIT {limit:UInt32}`,
        query_params: { ...params, id: person.appId ?? '' },
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ at: string; issue_id: string; type: string; message: string }>()),
    client
      .query({
        query: `SELECT DISTINCT JSONExtractString(properties, '$customer') AS customer FROM events
          WHERE ${SCOPE} AND distinct_id = {hash:String}
            AND JSONExtractString(properties, '$customer') != ''
          LIMIT 20`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ customer: string }>()),
    client
      .query({
        query: `SELECT DISTINCT toString(connection_id) AS connection FROM payments
          WHERE ${SCOPE} LIMIT 50`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ connection: string }>()),
  ])
  const ids = new Set(customers.map((c) => c.customer))
  if (person.appId) ids.add(person.appId)
  const hashes = connections.flatMap((c) => [...ids].map((id) => customerHash(c.connection, id)))
  const payments =
    hashes.length === 0
      ? []
      : await client
          .query({
            query: `SELECT toString(at) AS at, gateway, status, amount, currency FROM payments FINAL
              WHERE ${SCOPE} AND customer IN {hashes:Array(String)}
              ORDER BY at DESC LIMIT {limit:UInt32}`,
            query_params: { ...params, hashes },
            format: 'JSONEachRow',
          })
          .then((r) =>
            r.json<{
              at: string
              gateway: string
              status: string
              amount: string
              currency: string
            }>(),
          )
  const items: TimelineItem[] = [
    ...events.map((e) => ({ kind: 'event' as const, at: iso(e.at), event: e.event, path: e.path })),
    ...errors.map((e) => ({
      kind: 'error' as const,
      at: iso(e.at),
      issueId: e.issue_id,
      type: e.type,
      message: e.message,
    })),
    ...payments.map((p) => ({
      kind: 'payment' as const,
      at: iso(p.at),
      gateway: p.gateway,
      status: p.status,
      amount: Number(p.amount),
      currency: p.currency,
    })),
  ]
  return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
}

/** The profiles of some people, by the hash events keep: for lists of inactive or returning people. */
export async function peopleByHash(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  hashes: string[],
): Promise<PersonSummary[]> {
  if (hashes.length === 0) return []
  const result = await client.query({
    query: `SELECT ${SUMMARY} FROM person_updates
      WHERE ${SCOPE} AND person IN {people:Array(String)}
      GROUP BY person`,
    query_params: { org: orgId, project: projectId, people: hashes },
    format: 'JSONEachRow',
  })
  const found = new Map((await result.json<SummaryRow>()).map((r) => [r.person, toSummary(r)]))
  return hashes.flatMap((h) => {
    const p = found.get(h)
    return p ? [p] : []
  })
}
