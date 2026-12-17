import { createHash } from 'node:crypto'
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import type pg from 'pg'

/** Failed tries of one step before it is locked. */
export const ATTEMPT_LIMIT = 5
/** Failures older than this no longer count. */
export const ATTEMPT_WINDOW_MS = 15 * 60_000
/** How long a step stays locked. */
export const LOCK_MS = 15 * 60_000

/** The sign-in steps that count failures, and what each one is counted by. */
const PASSWORD = '/sign-in/email'
const CODES = [
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/verify-otp',
]

/** Keys are hashed: the table never holds an email or a user id. */
export const attemptKey = (kind: 'password' | 'code', who: string) =>
  createHash('sha256').update(`${kind}:${who.trim().toLowerCase()}`).digest('hex')

/** When the key's lock ends, or null when it is not locked. */
export async function lockedUntil(pool: pg.Pool, key: string, now = new Date()) {
  const { rows } = await pool.query<{ locked_until: Date | null }>(
    'select locked_until from auth_attempt where key = $1',
    [key],
  )
  const until = rows[0]?.locked_until ?? null
  return until && until > now ? until : null
}

/** Counts one failure; returns the end of the lock when this one reached the limit. */
export async function recordFailure(pool: pg.Pool, key: string, now = new Date()) {
  const windowStart = new Date(now.getTime() - ATTEMPT_WINDOW_MS)
  const lockEnd = new Date(now.getTime() + LOCK_MS)
  const { rows } = await pool.query<{ failures: number; locked_until: Date | null }>(
    `insert into auth_attempt as a (key, failures, first_failed_at) values ($1, 1, $2)
     on conflict (key) do update set
       failures = case when a.first_failed_at < $3 then 1 else a.failures + 1 end,
       first_failed_at = case when a.first_failed_at < $3 then $2 else a.first_failed_at end
     returning failures, locked_until`,
    [key, now, windowStart],
  )
  const failures = rows[0]?.failures ?? 0
  if (failures < ATTEMPT_LIMIT) return null
  // Locked: the count starts again once the lock is over.
  await pool.query(
    'update auth_attempt set locked_until = $2, failures = 0, first_failed_at = $3 where key = $1',
    [key, lockEnd, now],
  )
  return lockEnd
}

export async function clearAttempts(pool: pg.Pool, key: string) {
  await pool.query('delete from auth_attempt where key = $1', [key])
}

function tooMany(until: Date) {
  const minutes = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000))
  return new APIError('TOO_MANY_REQUESTS', {
    message: `Too many failed attempts. Try again in ${minutes} minutes.`,
    code: 'TOO_MANY_ATTEMPTS',
  })
}

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]

/** Who a code step belongs to: the signed-in person, or the one halfway through sign-in. */
async function codeUser(ctx: HookContext): Promise<string | null> {
  const session = await getSessionFromCtx(ctx).catch(() => null)
  if (session) return session.user.id
  const cookie = ctx.context.createAuthCookie('two_factor')
  const id = await ctx.getSignedCookie(cookie.name, ctx.context.secret).catch(() => null)
  if (!id) return null
  const pending = await ctx.context.internalAdapter.findVerificationValue(id).catch(() => null)
  return pending?.value ?? null
}

async function keyOf(ctx: HookContext): Promise<string | null> {
  if (ctx.path === PASSWORD) {
    const email = (ctx.body as { email?: unknown } | undefined)?.email
    return typeof email === 'string' && email ? attemptKey('password', email) : null
  }
  if (CODES.includes(ctx.path)) {
    const user = await codeUser(ctx)
    return user ? attemptKey('code', user) : null
  }
  return null
}

/**
 * Better Auth hooks that stop guessing: after 5 wrong passwords for one
 * email, or 5 wrong two-step codes for one person, in 15 minutes, that step
 * is refused for 15 minutes on every instance. They run for the panel's own
 * calls (auth.api) and for /api/auth alike. Passkeys, Google, GitHub and
 * single sign-on are not counted: nothing there can be guessed.
 */
export function attemptHooks(pool: pg.Pool) {
  // The key found before the step, for after it: a code that worked has
  // already used up what told whose it was.
  const keys = new WeakMap<object, string>()
  return {
    before: createAuthMiddleware(async (ctx) => {
      const key = await keyOf(ctx)
      if (!key) return
      const until = await lockedUntil(pool, key)
      if (until) throw tooMany(until)
      keys.set(ctx.context, key)
    }),
    after: createAuthMiddleware(async (ctx) => {
      const key = keys.get(ctx.context)
      if (!key) return
      const returned = ctx.context.returned
      if (!(returned instanceof APIError)) {
        await clearAttempts(pool, key)
        return
      }
      if (returned.statusCode !== 401 && returned.statusCode !== 400) return
      const until = await recordFailure(pool, key)
      if (until) throw tooMany(until)
    }),
  }
}
