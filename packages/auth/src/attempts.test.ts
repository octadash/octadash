import { createDb } from '@octadash/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTEMPT_LIMIT, attemptKey, lockedUntil, recordFailure } from './attempts'
import { migrateAll } from './migrate'
import { createAuth } from './options'

const url = process.env.DATABASE_URL
const email = 'bia@attempts.test'
const password = 'correct horse battery'

describe.skipIf(!url)('failed sign-in attempts (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const auth = createAuth({
    pool,
    secret: 'attempts-test-secret-with-at-least-32-characters',
    baseURL: 'http://localhost:3000',
    openSignup: true,
  })
  const clean = async () => {
    await pool.query("delete from auth_user where email like '%@attempts.test'")
    await pool.query('delete from auth_attempt where key = any($1)', [
      [attemptKey('password', email), attemptKey('password', 'other@attempts.test'), 'k-window'],
    ])
  }
  const signIn = (pass: string) =>
    auth.api
      .signInEmail({ body: { email, password: pass }, headers: new Headers() })
      .then(() => 'ok')
      .catch((error: { statusCode?: number }) => error.statusCode)

  beforeAll(async () => {
    await migrateAll(db, pool)
    await clean()
    await auth.api.signUpEmail({ body: { name: 'Bia', email, password } })
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('locks the password after 5 wrong tries, even the right one, and a success clears it', async () => {
    expect(await signIn('wrong 1')).toBe(401)
    expect(await signIn(password)).toBe('ok')
    // The success cleared the count: 4 more wrong tries still leave it open.
    for (let i = 0; i < ATTEMPT_LIMIT - 1; i++) expect(await signIn('wrong')).toBe(401)
    expect(await signIn(password)).toBe('ok')
    for (let i = 0; i < ATTEMPT_LIMIT - 1; i++) expect(await signIn('wrong')).toBe(401)
    expect(await signIn('wrong')).toBe(429)
    expect(await signIn(password)).toBe(429)
    expect(await lockedUntil(pool, attemptKey('password', email.toUpperCase()))).toBeInstanceOf(
      Date,
    )
    // Other addresses are not locked.
    expect(await lockedUntil(pool, attemptKey('password', 'other@attempts.test'))).toBeNull()
  }, 30_000)

  it('forgets failures older than the window', async () => {
    const start = new Date('2026-12-16T10:00:00Z')
    for (let i = 0; i < ATTEMPT_LIMIT - 1; i++) await recordFailure(pool, 'k-window', start)
    const later = new Date(start.getTime() + 16 * 60_000)
    expect(await recordFailure(pool, 'k-window', later)).toBeNull()
    expect(await lockedUntil(pool, 'k-window', later)).toBeNull()
  })
})
