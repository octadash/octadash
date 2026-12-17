import { createHmac } from 'node:crypto'
import { createDb } from '@octadash/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { attemptKey } from './attempts'
import { migrateAll } from './migrate'
import { createAuth, socialFromEnv, socialProviders } from './options'

describe('sign-in providers from the environment', () => {
  it('takes a provider only with both values', () => {
    const social = socialFromEnv({
      OCTADASH_GOOGLE_CLIENT_ID: 'id',
      OCTADASH_GOOGLE_CLIENT_SECRET: 'secret',
      OCTADASH_GITHUB_CLIENT_ID: 'id',
    })
    expect(social).toEqual({ google: { clientId: 'id', clientSecret: 'secret' } })
    expect(socialProviders(social)).toEqual(['google'])
  })

  it('offers none without keys', () => {
    expect(socialProviders(socialFromEnv({}))).toEqual([])
  })
})

/** RFC 6238 code for the secret inside an otpauth link (base32), as an authenticator app makes it. */
function appCode(uri: string, at = Date.now()): string {
  const secret = new URL(uri).searchParams.get('secret') ?? ''
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const char of secret.replace(/=+$/, '')) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0')
  }
  const bytes = Buffer.from(bits.match(/.{8}/g)?.map((byte) => Number.parseInt(byte, 2)) ?? [])
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)))
  const hash = createHmac('sha1', bytes).update(counter).digest()
  const offset = (hash[hash.length - 1] ?? 0) & 0xf
  const value = (hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000
  return value.toString().padStart(6, '0')
}

/** The cookies a response set, as one Cookie header for the next request. */
function cookiesOf(response: Headers, previous = ''): string {
  const jar = new Map<string, string>()
  for (const part of previous.split('; ').filter(Boolean)) {
    const [name, ...rest] = part.split('=')
    if (name) jar.set(name, rest.join('='))
  }
  for (const line of response.getSetCookie()) {
    const pair = line.split(';')[0] ?? ''
    const [name, ...rest] = pair.split('=')
    if (name) jar.set(name, rest.join('='))
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
}

const url = process.env.DATABASE_URL
const email = 'ana@two-factor.test'
const password = 'correct horse battery'

describe.skipIf(!url)('two-step sign-in (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const auth = createAuth({
    pool,
    secret: 'two-factor-test-secret-with-at-least-32-chars',
    baseURL: 'http://localhost:3000',
    openSignup: true,
  })
  const clean = () => pool.query("delete from auth_user where email like '%@two-factor.test'")

  beforeAll(async () => {
    await migrateAll(db, pool)
    await clean()
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  // Several sign-ins, each hashing a password with scrypt: about 4 s on a CI
  // runner alone, more while other test files share its CPUs.
  it('asks for the app code after the password once it is on, and a backup code works once', async () => {
    const signUp = await auth.api.signUpEmail({
      body: { name: 'Ana', email, password },
      returnHeaders: true,
    })
    let cookie = cookiesOf(signUp.headers)

    const enabled = await auth.api.enableTwoFactor({
      body: { password },
      headers: new Headers({ cookie }),
    })
    if (!('totpURI' in enabled) || !enabled.totpURI) throw new Error('no TOTP link')
    expect(enabled.backupCodes).toHaveLength(10)

    // Not on until a code from the app confirms it.
    const before = await auth.api.signInEmail({ body: { email, password } })
    expect('twoFactorRedirect' in before).toBe(false)

    const confirmed = await auth.api.verifyTOTP({
      body: { code: appCode(enabled.totpURI) },
      headers: new Headers({ cookie }),
      returnHeaders: true,
    })
    cookie = cookiesOf(confirmed.headers, cookie)

    // Password alone no longer signs in.
    const step = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true })
    expect(step.response).toMatchObject({ twoFactorRedirect: true })
    const pending = cookiesOf(step.headers)
    await expect(
      auth.api.verifyTOTP({ body: { code: '000000' }, headers: new Headers({ cookie: pending }) }),
    ).rejects.toThrow()
    const done = await auth.api.verifyTOTP({
      body: { code: appCode(enabled.totpURI) },
      headers: new Headers({ cookie: pending }),
    })
    expect(done.token).toBeTruthy()

    // A backup code works once.
    const backup = enabled.backupCodes[0] as string
    const again = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true })
    const used = await auth.api.verifyBackupCode({
      body: { code: backup },
      headers: new Headers({ cookie: cookiesOf(again.headers) }),
    })
    expect(used.token).toBeTruthy()
    const third = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true })
    await expect(
      auth.api.verifyBackupCode({
        body: { code: backup },
        headers: new Headers({ cookie: cookiesOf(third.headers) }),
      }),
    ).rejects.toThrow()

    // Five wrong codes for the person lock the step, the right code too,
    // even from a new sign-in.
    const tries = async (code: string) => {
      const next = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true })
      return auth.api
        .verifyTOTP({ body: { code }, headers: new Headers({ cookie: cookiesOf(next.headers) }) })
        .then(() => 'ok')
        .catch((error: { statusCode?: number }) => error.statusCode)
    }
    const userId = (await pool.query('select id from auth_user where email = $1', [email])).rows[0]
      .id as string
    const unlock = () =>
      pool.query('delete from auth_attempt where key = $1', [attemptKey('code', userId)])
    // The wrong backup code above already counted once.
    await unlock()
    for (let i = 0; i < 4; i++) expect(await tries('000000')).toBe(401)
    expect(await tries('000000')).toBe(429)
    expect(await tries(appCode(enabled.totpURI))).toBe(429)
    await unlock()
    expect(await tries(appCode(enabled.totpURI))).toBe('ok')

    // Off with the password: the password alone signs in again.
    await auth.api.disableTwoFactor({ body: { password }, headers: new Headers({ cookie }) })
    const after = await auth.api.signInEmail({ body: { email, password } })
    expect('twoFactorRedirect' in after).toBe(false)
  }, 60_000)
})
