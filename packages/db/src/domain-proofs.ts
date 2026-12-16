import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'

/** Where the proof goes: a TXT record at this name under the domain. */
export const PROOF_HOST = '_octadash'
/** The text of the TXT record, before the token. */
export const PROOF_PREFIX = 'octadash-verify='

/** A pending proof is looked for every 10 minutes for two weeks, a proved one once a day. */
const PENDING_EVERY_MS = 10 * 60_000
const PENDING_FOR_MS = 14 * 24 * 60 * 60_000
const PROVED_EVERY_MS = 23 * 60 * 60_000

export interface DomainProof {
  domain: string
  /** The TXT record to add: name and value. */
  record: { name: string; value: string }
  method: 'dns' | 'owner' | null
  verifiedAt: Date | null
  confirmedBy: string | null
  checkedAt: Date | null
  createdAt: Date
}

type Row = {
  domain: string
  token: string
  method: 'dns' | 'owner' | null
  verified_at: Date | null
  confirmed_by: string | null
  checked_at: Date | null
  created_at: Date
}

const toProof = (row: Row): DomainProof => ({
  domain: row.domain,
  record: { name: `${PROOF_HOST}.${row.domain}`, value: `${PROOF_PREFIX}${row.token}` },
  method: row.method,
  verifiedAt: row.verified_at,
  confirmedBy: row.confirmed_by,
  checkedAt: row.checked_at,
  createdAt: row.created_at,
})

/** The registered domains the monitors of some products (null: every one) use. */
export async function listProjectDomains(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
): Promise<string[]> {
  if (projectIds?.length === 0) return []
  let query = db
    .selectFrom('project_domain')
    .select('domain')
    .distinct()
    .where('org_id', '=', orgId)
  if (projectIds) query = query.where('project_id', 'in', projectIds)
  return (await query.orderBy('domain').execute()).map((r) => r.domain)
}

/** The proofs of some domains of an organization, started or not. */
export async function listDomainProofs(db: Db, orgId: string, domains: string[]) {
  if (domains.length === 0) return new Map<string, DomainProof>()
  const rows = await db
    .selectFrom('domain_proof')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('domain', 'in', domains)
    .execute()
  return new Map(rows.map((row) => [row.domain, toProof(row)]))
}

/**
 * Starts proving a domain: the TXT record to add. Asking again gives the
 * same record, so instructions already followed stay valid.
 */
export async function startDomainProof(
  db: Db,
  orgId: string,
  domain: string,
): Promise<DomainProof> {
  const name = domain.trim().toLowerCase()
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(name))
    throw new Error('Not a domain name.')
  await db
    .insertInto('domain_proof')
    .values({
      id: uuidv7(),
      org_id: orgId,
      domain: name,
      token: randomBytes(18).toString('base64url'),
      method: null,
      verified_at: null,
      confirmed_by: null,
      checked_at: null,
    })
    .onConflict((oc) => oc.columns(['org_id', 'domain']).doNothing())
    .execute()
  const row = await db
    .selectFrom('domain_proof')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('domain', '=', name)
    .executeTakeFirstOrThrow()
  return toProof(row)
}

/**
 * Notes what DNS said about a domain's record. Found proves it (by DNS);
 * missing undoes a DNS proof, never an owner's confirmation. Null (DNS did
 * not answer) changes nothing but the time.
 */
export async function recordDomainProofCheck(
  db: Db,
  orgId: string,
  domain: string,
  found: boolean | null,
  at: Date,
) {
  const row = await db
    .selectFrom('domain_proof')
    .select(['method', 'verified_at'])
    .where('org_id', '=', orgId)
    .where('domain', '=', domain)
    .executeTakeFirst()
  if (!row) return null
  const update =
    found === true
      ? {
          method: 'dns' as const,
          verified_at: row.method === 'dns' && row.verified_at ? row.verified_at : at,
          confirmed_by: null,
          checked_at: at,
        }
      : found === false && row.method === 'dns'
        ? { method: null, verified_at: null, checked_at: at }
        : { checked_at: at }
  await db
    .updateTable('domain_proof')
    .set(update)
    .where('org_id', '=', orgId)
    .where('domain', '=', domain)
    .execute()
  return found
}

/** The owner says the domain is theirs: only where sign-up is closed (the caller checks). */
export async function confirmDomainByOwner(
  db: Db,
  orgId: string,
  domain: string,
  userId: string,
  at: Date,
) {
  await startDomainProof(db, orgId, domain)
  await db
    .updateTable('domain_proof')
    .set({ method: 'owner', verified_at: at, confirmed_by: userId })
    .where('org_id', '=', orgId)
    .where('domain', '=', domain.trim().toLowerCase())
    .where((eb) => eb.or([eb('method', 'is', null), eb('method', '!=', 'dns')]))
    .execute()
}

/** Takes a proof away: the record and the confirmation are forgotten. */
export async function removeDomainProof(db: Db, orgId: string, domain: string) {
  const result = await db
    .deleteFrom('domain_proof')
    .where('org_id', '=', orgId)
    .where('domain', '=', domain.trim().toLowerCase())
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}

/** Whether a domain is proved, by DNS or by its owner: what the active checks will ask. */
export async function isDomainProved(db: Db, orgId: string, domain: string) {
  const row = await db
    .selectFrom('domain_proof')
    .select('verified_at')
    .where('org_id', '=', orgId)
    .where('domain', '=', domain)
    .executeTakeFirst()
  return Boolean(row?.verified_at)
}

/** Proofs whose record the worker should look for now, across organizations. */
export async function domainProofsDue(db: Db, at: Date, limit: number) {
  const now = at.getTime()
  return db
    .selectFrom('domain_proof')
    .select(['org_id', 'domain', 'token'])
    .where((eb) =>
      eb.or([
        eb.and([
          eb('verified_at', 'is', null),
          eb('created_at', '>', new Date(now - PENDING_FOR_MS)),
          eb.or([
            eb('checked_at', 'is', null),
            eb('checked_at', '<', new Date(now - PENDING_EVERY_MS)),
          ]),
        ]),
        eb.and([eb('method', '=', 'dns'), eb('checked_at', '<', new Date(now - PROVED_EVERY_MS))]),
      ]),
    )
    .orderBy(sql`checked_at nulls first`)
    .limit(limit)
    .execute()
}
