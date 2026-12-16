import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import {
  confirmDomainByOwner,
  domainProofsDue,
  isDomainProved,
  listDomainProofs,
  listProjectDomains,
  recordDomainProofCheck,
  removeDomainProof,
  startDomainProof,
} from './domain-proofs'
import { migrateToLatest } from './migrate'
import { createProject } from './projects'
import { setProjectDomains } from './subdomains'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000d0a1e'
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000)

describe.skipIf(!url)('domain proofs (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('domain_proof').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
  })
  afterAll(async () => {
    await db.deleteFrom('domain_proof').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('lists the domains of the products', async () => {
    const shop = (await createProject(db, org, { name: 'Proof Shop' })).id
    const blog = (await createProject(db, org, { name: 'Proof Blog' })).id
    await setProjectDomains(db, org, shop, ['example.com', 'example.com.br'])
    await setProjectDomains(db, org, blog, ['example.com'])
    expect(await listProjectDomains(db, org, null)).toEqual(['example.com', 'example.com.br'])
    expect(await listProjectDomains(db, org, [blog])).toEqual(['example.com'])
  })

  it('gives the same record each time, proves by DNS and undoes when it is gone', async () => {
    const first = await startDomainProof(db, org, 'Example.com')
    const again = await startDomainProof(db, org, 'example.com')
    expect(again.record).toEqual(first.record)
    expect(first.record.name).toBe('_octadash.example.com')
    expect(first.record.value).toMatch(/^octadash-verify=[\w-]{24}$/)
    expect((await domainProofsDue(db, at(0), 100)).map((p) => p.domain)).toContain('example.com')

    await recordDomainProofCheck(db, org, 'example.com', true, at(0))
    expect(await isDomainProved(db, org, 'example.com')).toBe(true)
    // Looked at once a day after it is proved; a failed lookup changes nothing.
    expect((await domainProofsDue(db, at(30), 100)).map((p) => p.domain)).not.toContain(
      'example.com',
    )
    await recordDomainProofCheck(db, org, 'example.com', null, at(60))
    expect(await isDomainProved(db, org, 'example.com')).toBe(true)
    await recordDomainProofCheck(db, org, 'example.com', false, at(60 * 24))
    expect(await isDomainProved(db, org, 'example.com')).toBe(false)
  })

  it("keeps an owner's confirmation when the record is missing, and forgets on request", async () => {
    await confirmDomainByOwner(db, org, 'example.com.br', 'user-1', at(0))
    await recordDomainProofCheck(db, org, 'example.com.br', false, at(1))
    const proof = (await listDomainProofs(db, org, ['example.com.br'])).get('example.com.br')
    expect(proof?.method).toBe('owner')
    expect(proof?.confirmedBy).toBe('user-1')
    expect(await removeDomainProof(db, org, 'example.com.br')).toBe(true)
    expect(await isDomainProved(db, org, 'example.com.br')).toBe(false)
    await expect(startDomainProof(db, org, 'not a domain')).rejects.toThrow()
  })
})
