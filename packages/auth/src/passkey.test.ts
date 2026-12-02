import { createDb } from '@octadash/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'
import { createAuth } from './options'

const url = process.env.DATABASE_URL

describe.skipIf(!url)('passkeys (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const auth = createAuth({
    pool,
    secret: 'passkey-test-secret-with-at-least-32-characters',
    baseURL: 'https://octadash.example.com',
  })

  beforeAll(async () => {
    await migrateAll(db, pool)
  })
  afterAll(async () => {
    await pool.end()
  })

  it('keeps passkeys in auth_passkey', async () => {
    const { rows } = await pool.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name = 'auth_passkey'",
    )
    expect(rows.map((row) => row.column_name)).toEqual(
      expect.arrayContaining(['userId', 'credentialID', 'publicKey', 'counter']),
    )
  })

  it('asks the device for its lock, for the address in OCTADASH_URL', async () => {
    const options = await auth.api.generatePasskeyAuthenticationOptions({ headers: new Headers() })
    expect(options.rpId).toBe('octadash.example.com')
    expect(options.userVerification).toBe('required')
    // No email first: the device offers the passkeys it holds for this address.
    expect(options.allowCredentials ?? []).toEqual([])
  })

  it('makes no passkey without a signed-in person', async () => {
    await expect(
      auth.api.generatePasskeyRegistrationOptions({ headers: new Headers() }),
    ).rejects.toThrow()
  })
})
