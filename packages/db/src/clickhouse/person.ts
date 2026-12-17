import { personId } from '@octadash/core'
import type { ClickHouseClient } from './client'

/**
 * Deleting one person's data from a product, when they ask (LGPD art. 18,
 * GDPR art. 17). The app names the person by the id it sends (a user id, the
 * distinct_id, an e-mail used as id); Octadash stored most of it only as that
 * id's hash with the product, so both are looked for:
 *
 * - events: `distinct_id` is the hash.
 * - person_updates (the profile, when the product keeps one): `person` is the hash.
 * - errors: `person` is the id, or `h:` and the hash when the id looked like
 *   an e-mail or a document.
 * - received (everything kept as it came): the hash anywhere in the payload,
 *   where the ingest replaced each person id by it.
 * - logs, spans and metrics: an attribute whose name says it is a person
 *   (`enduser.id`, `user.id`, `user_id`, `customer`...) holding the id or the
 *   hash. Free text (a log line's body) is not searched: a short id would
 *   match other people's lines.
 * - usage_costs and ai_calls: `customer` equal to the id, and the AI call's
 *   `person` equal to the hash, lose them; the cost stays, since what the
 *   product spent did happen.
 * - ai_ratings (verdicts on AI answers): `person` is the hash.
 *
 * Rows go through ClickHouse mutations, which run in the background and are
 * gone within minutes. Money (payments and subscriptions) is the payment
 * gateway's record, kept for the tax and accounting duties the law asks of
 * it, and files over 1 MB kept as they came are not opened; both expire with
 * the product's retention.
 */

/** Attribute names that hold who a person is. */
const PERSON_ATTRIBUTE = '(?i)(^|[._])(enduser|user|person|customer|distinct|account)([._]?id)?$'

/** Where a person shows up, per table, and whether the row goes or only loses the id. */
const PLACES = [
  { table: 'events', action: 'delete', where: 'distinct_id = {hash:String}' },
  { table: 'person_updates', action: 'delete', where: 'person = {hash:String}' },
  {
    table: 'errors',
    action: 'delete',
    where: "person IN ({id:String}, concat('h:', {hash:String}))",
  },
  { table: 'received', action: 'delete', where: 'position(payload, {hash:String}) > 0' },
  ...(['logs', 'spans', 'metrics'] as const).map((table) => ({
    table,
    action: 'delete' as const,
    where: `arrayExists((k, v) -> v IN ({id:String}, {hash:String}) AND match(k, {attribute:String}),
      mapKeys(attributes), mapValues(attributes))`,
  })),
  { table: 'ai_ratings', action: 'delete', where: 'person = {hash:String}' },
  {
    table: 'usage_costs',
    action: 'anonymize',
    where: 'customer = {id:String}',
    set: "customer = ''",
  },
  {
    table: 'ai_calls',
    action: 'anonymize',
    where: 'customer = {id:String} OR person = {hash:String}',
    set: "customer = if(customer = {id:String}, '', customer), person = if(person = {hash:String}, '', person)",
  },
] as const

export type PersonTable = (typeof PLACES)[number]['table']
export const PERSON_TABLES = PLACES.map((p) => p.table) as PersonTable[]

/** Rows found per table: deleted, or (costs) kept without the id. */
export type PersonRows = Record<PersonTable, number>

/**
 * Finds the person's rows in one product, then deletes them (or removes the id
 * from cost rows). Returns how many rows each table had. An empty id finds
 * nothing and changes nothing.
 */
export async function erasePerson(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  id: string,
  options: { wait?: boolean } = {},
): Promise<PersonRows> {
  const rows = Object.fromEntries(PERSON_TABLES.map((t) => [t, 0])) as PersonRows
  const sent = id.trim()
  if (!sent) return rows
  const query_params = {
    org: orgId,
    project: projectId,
    id: sent,
    hash: personId(projectId, sent),
    attribute: PERSON_ATTRIBUTE,
  }
  const scope = 'org_id = {org:UUID} AND project_id = {project:UUID}'
  for (const place of PLACES) {
    const result = await client.query({
      query: `SELECT count() AS n FROM ${place.table} WHERE ${scope} AND (${place.where})`,
      query_params,
      format: 'JSONEachRow',
    })
    const [first] = await result.json<{ n: string }>()
    const n = Number(first?.n ?? 0)
    rows[place.table] = n
    if (n === 0) continue
    await client.command({
      query:
        place.action === 'delete'
          ? `ALTER TABLE ${place.table} DELETE WHERE ${scope} AND (${place.where})`
          : `ALTER TABLE ${place.table} UPDATE ${'set' in place ? place.set : "customer = ''"} WHERE ${scope} AND (${place.where})`,
      query_params,
      // Tests wait for the rows to be gone; the panel does not.
      ...(options.wait ? { clickhouse_settings: { mutations_sync: '1' as const } } : {}),
    })
  }
  return rows
}
