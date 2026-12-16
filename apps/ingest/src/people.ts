import { createHash } from 'node:crypto'
import { type PersonUpdateRow, toClickHouseTime } from '@octadash/db'
import type { IngestScope } from './keys'
import { personal, personId, withoutPersonalData } from './privacy'

/**
 * Person profiles, for products that keep them (off by default). What the app
 * says about a person comes in `$set` (later wins) and `$set_once` (first
 * wins), on any event, on PostHog's `$identify` and `$set` events and on
 * `/engage/`. The same rule as everywhere else holds: e-mail, phone, CPF,
 * CNPJ, password, address and values that look like an e-mail or a document
 * are dropped (privacy.ts). The id the app sent is kept as it came only when
 * it does not look like one of those; the hash always is.
 */

const MAX_KEYS = 200
const MAX_KEY = 200
const MAX_VALUE = 1000

/** Something the app sent about one person. */
export interface PersonSeen {
  distinctId: string
  at: Date
  set?: unknown
  setOnce?: unknown
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The properties kept, each value as JSON text. */
export function personProperties(value: unknown): Record<string, string> {
  if (!isObject(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, v] of Object.entries(withoutPersonalData(value).properties)) {
    if (Object.keys(out).length >= MAX_KEYS) break
    if (!key || key.length > MAX_KEY || v === undefined) continue
    const text = JSON.stringify(v)
    if (text.length <= MAX_VALUE) out[key] = text
  }
  return out
}

/**
 * Remembers what each person last sent, so a person who sends 50 events a
 * minute with nothing new writes one row an hour, not one per batch.
 */
export class RecentPeople {
  private readonly seen = new Map<string, { digest: string; until: number }>()
  constructor(
    private readonly ttlMs = 60 * 60_000,
    private readonly maxEntries = 100_000,
  ) {}

  /** True when this person sent the same thing within the hour. */
  repeat(key: string, digest: string, now: number): boolean {
    const hit = this.seen.get(key)
    if (hit && hit.until > now && hit.digest === digest) return true
    if (this.seen.size >= this.maxEntries) this.seen.delete(this.seen.keys().next().value ?? '')
    this.seen.delete(key)
    this.seen.set(key, { digest, until: now + this.ttlMs })
    return false
  }
}

/**
 * The rows for `person_updates`: one per person in the batch, the batch's
 * `$set` merged in time order and its `$set_once` first come first. Nothing
 * when the product keeps no profiles.
 */
export function personRows(
  scope: IngestScope,
  seen: PersonSeen[],
  recent: RecentPeople,
  now: number,
): PersonUpdateRow[] {
  if (!scope.person_profiles) return []
  const byPerson = new Map<
    string,
    { id: string; at: Date; first: Date; set: Record<string, string>; once: Record<string, string> }
  >()
  for (const s of [...seen].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const id = s.distinctId.trim().slice(0, 200)
    if (!id) continue
    const person = personId(scope.project_id, id)
    const entry = byPerson.get(person) ?? { id, at: s.at, first: s.at, set: {}, once: {} }
    Object.assign(entry.set, personProperties(s.set))
    for (const [k, v] of Object.entries(personProperties(s.setOnce))) entry.once[k] ??= v
    if (s.at > entry.at) entry.at = s.at
    byPerson.set(person, entry)
  }
  const rows: PersonUpdateRow[] = []
  for (const [person, e] of byPerson) {
    const digest = createHash('sha1')
      .update(JSON.stringify([e.set, e.once]))
      .digest('hex')
    if (recent.repeat(`${scope.project_id}:${person}`, digest, now)) continue
    rows.push({
      org_id: scope.org_id,
      project_id: scope.project_id,
      person,
      app_id: personal(e.id) ? '' : e.id,
      at: toClickHouseTime(e.at),
      first_at: toClickHouseTime(e.first),
      set: e.set,
      set_once: e.once,
    })
  }
  return rows
}

/** What a PostHog `$set` event or `/engage/` item says about a person. */
export function personSeenIn(item: Record<string, unknown>, at: Date): PersonSeen | null {
  const properties = isObject(item.properties) ? item.properties : {}
  const id = [item.distinct_id, item.$distinct_id, properties.distinct_id].find(
    (v): v is string => typeof v === 'string' && v.length > 0,
  )
  if (!id) return null
  return {
    distinctId: id,
    at,
    set: item.$set ?? properties.$set,
    setOnce: item.$set_once ?? properties.$set_once,
  }
}
