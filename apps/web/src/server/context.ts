import { buildAuthOptions, socialFromEnv, trustedOriginsFromEnv } from '@octadash/auth'
import { parseEnv, webEnvSchema } from '@octadash/core'
import { createClickHouse, createDb } from '@octadash/db'
import { storageFromEnv } from '@octadash/storage'
import { betterAuth } from 'better-auth'
import { nextCookies } from 'better-auth/next-js'

/**
 * Process-wide services for the panel. Created on first use, not at import time,
 * so `next build` works without a database or secrets.
 */
function createServices() {
  const env = parseEnv(webEnvSchema)
  const { db, pool } = createDb(env.DATABASE_URL, { applicationName: 'octadash-web' })
  const clickhouse = createClickHouse(env.CLICKHOUSE_URL, { applicationName: 'octadash-web' })
  const options = buildAuthOptions({
    pool,
    secret: env.OCTADASH_SECRET,
    baseURL: env.OCTADASH_URL,
    openSignup: env.OCTADASH_OPEN_SIGNUP,
    social: socialFromEnv(env),
    ssoTrustedOrigins: trustedOriginsFromEnv(env.OCTADASH_SSO_TRUSTED_ORIGINS),
  })
  // nextCookies lets server actions set the session cookie; it must be the last plugin.
  const auth = betterAuth({ ...options, plugins: [...options.plugins, nextCookies()] })
  // Receipts of expenses; undefined when no file storage is set.
  const files = storageFromEnv(env)
  return { env, db, pool, auth, clickhouse, files }
}

type Services = ReturnType<typeof createServices>

// Kept on globalThis so hot reload in development does not open new pools.
const store = globalThis as unknown as { __octadash?: Services }

export function services(): Services {
  store.__octadash ??= createServices()
  return store.__octadash
}
