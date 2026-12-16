import { z } from 'zod'

const logLevel = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info')

/** Settings shared by every process (web, ingest, worker). */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: logLevel,
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
})

/** ClickHouse over HTTP, database in the path: http://user:pass@clickhouse:8123/octadash */
export const clickhouseEnvSchema = z.object({
  CLICKHOUSE_URL: z.url({ protocol: /^https?$/ }),
})

/**
 * File storage (S3-compatible). The compose points it at the bundled Garage;
 * any S3, R2 or S3-compatible bucket works the same. Unset: files that do not
 * fit a ClickHouse row are counted, not kept.
 */
export const storageEnvSchema = z.object({
  /** http://garage:3900, https://<account>.r2.cloudflarestorage.com... */
  STORAGE_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  STORAGE_BUCKET: z.string().min(1).default('octadash'),
  /** "garage" for the bundled store, "auto" for R2, the bucket's region for S3. */
  STORAGE_REGION: z.string().min(1).default('garage'),
  STORAGE_ACCESS_KEY_ID: z.string().min(1).optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().min(1).optional(),
})

/**
 * Where `octadash backup` writes. Each setting left unset falls back to the
 * file storage's, so by default backups go to the same bucket under
 * `backups/`. Pointing them at a bucket on another machine (S3, R2, B2) is
 * what protects against losing the server. ClickHouse writes its part itself,
 * so the endpoint must answer from the ClickHouse container too.
 */
const unsetWhenBlank = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === 'string' && !value.trim() ? undefined : value), schema)

export const backupEnvSchema = storageEnvSchema.extend({
  OCTADASH_BACKUP_ENDPOINT: unsetWhenBlank(z.url({ protocol: /^https?$/ }).optional()),
  OCTADASH_BACKUP_BUCKET: unsetWhenBlank(z.string().min(1).optional()),
  OCTADASH_BACKUP_REGION: unsetWhenBlank(z.string().min(1).optional()),
  OCTADASH_BACKUP_ACCESS_KEY_ID: unsetWhenBlank(z.string().min(1).optional()),
  OCTADASH_BACKUP_SECRET_ACCESS_KEY: unsetWhenBlank(z.string().min(1).optional()),
  /** Folder in the bucket, ending in a slash. */
  OCTADASH_BACKUP_PREFIX: unsetWhenBlank(z.string().default('backups/'))
    .transform((value) => `${value.replace(/^\/+|\/+$/g, '')}/`)
    .refine(
      (value) => value !== '/' && value !== 'files/',
      'OCTADASH_BACKUP_PREFIX needs its own folder',
    ),
  /** Complete backups kept; older ones are deleted after each new one. */
  OCTADASH_BACKUP_KEEP: unsetWhenBlank(z.coerce.number().int().min(1).default(7)),
  /**
   * Days a full ClickHouse copy is the base of the next backups, which then
   * hold only what changed. 0: every backup copies all of ClickHouse.
   */
  OCTADASH_BACKUP_FULL_EVERY_DAYS: unsetWhenBlank(
    z.coerce.number().int().min(0).max(365).default(7),
  ),
})

/** Valkey (or Redis) holding the ingest streams: redis://:pass@valkey:6379 */
const valkeyUrl = z.url({ protocol: /^rediss?$/ })

/**
 * A proxy in front answers on 80 and 443 (Coolify, Traefik, Caddy). Coolify
 * writes a domain as https://host:4000 to name the container port, and its
 * SERVICE_URL_* carries that port, which no visitor can reach. On, a port in
 * OCTADASH_URL and OCTADASH_INGEST_URL is dropped.
 */
const behindProxy = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

/** The address without the port, and without a trailing slash at the root. */
export function withoutPort(address: string): string {
  const url = new URL(address)
  url.port = ''
  const text = url.toString()
  return url.pathname === '/' && !url.search && !url.hash ? text.replace(/\/$/, '') : text
}

function dropPorts<
  T extends { OCTADASH_BEHIND_PROXY: boolean; OCTADASH_URL: string; OCTADASH_INGEST_URL?: string },
>(env: T): T {
  if (!env.OCTADASH_BEHIND_PROXY) return env
  return {
    ...env,
    OCTADASH_URL: withoutPort(env.OCTADASH_URL),
    ...(env.OCTADASH_INGEST_URL === undefined
      ? {}
      : { OCTADASH_INGEST_URL: withoutPort(env.OCTADASH_INGEST_URL) }),
  }
}

/** A value a compose file may pass as an empty string: empty reads as not set. */
const optionalText = z
  .string()
  .optional()
  .transform((value) => (value?.trim() ? value.trim() : undefined))

export const webEnvSchema = baseEnvSchema
  .extend({
    /** Public URL of the panel, e.g. https://octadash.example.com */
    OCTADASH_URL: z.url(),
    /** Public URL of the ingest service, used in SDK snippets and DSNs. */
    OCTADASH_INGEST_URL: z.url(),
    /** A proxy answers on 80/443: drop the container port from the two public URLs. */
    OCTADASH_BEHIND_PROXY: behindProxy,
    /** Secret used to sign sessions and encrypt integration credentials. */
    OCTADASH_SECRET: z.string().min(32, 'OCTADASH_SECRET must have at least 32 characters'),
    /** Anyone may create an account. Off on self-hosted installs: only the owner and invited people. */
    OCTADASH_OPEN_SIGNUP: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    /** Sign in with Google: an OAuth client of the Google Cloud console. Both or neither. */
    OCTADASH_GOOGLE_CLIENT_ID: optionalText,
    OCTADASH_GOOGLE_CLIENT_SECRET: optionalText,
    /** Sign in with GitHub: an OAuth app of GitHub. Both or neither. */
    OCTADASH_GITHUB_CLIENT_ID: optionalText,
    OCTADASH_GITHUB_CLIENT_SECRET: optionalText,
    /**
     * Single sign-on: identity providers on a private network (origins,
     * comma-separated) that the panel may reach. Public providers need nothing.
     */
    OCTADASH_SSO_TRUSTED_ORIGINS: optionalText,
    /** Live updates: the worker publishes changes here and the panel forwards them to open screens. */
    VALKEY_URL: valkeyUrl,
    /**
     * Once a day the panel asks GitHub whether a newer version exists and
     * tells owners and admins. Off: Octadash never calls GitHub.
     */
    OCTADASH_UPDATE_CHECK: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    /** "Check now" may reach private addresses, like the worker. Only for development. */
    OCTADASH_UPTIME_ALLOW_PRIVATE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    /** Days metric data points are kept (the worker applies it), shown on the Metrics screen. */
    OCTADASH_METRIC_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    /** Days spans are kept (the worker applies it), shown on the Traces screen. */
    OCTADASH_TRACE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(14),
  })
  .extend(clickhouseEnvSchema.shape)
  .extend(storageEnvSchema.shape)
  .transform(dropPorts)

export const ingestEnvSchema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().positive().default(4000),
    VALKEY_URL: valkeyUrl,
    /** Entries waiting in a stream before the ingest answers 429 (the worker is far behind). */
    OCTADASH_INGEST_QUEUE_MAX: z.coerce.number().int().positive().default(100_000),
    /**
     * Items a second each source may send, on average over 10 seconds, before
     * the ingest answers 429. A source can set its own. 0: no limit.
     */
    OCTADASH_INGEST_RATE_LIMIT: z.coerce.number().int().min(0).default(1000),
  })
  .extend(storageEnvSchema.shape)

const allowPrivate = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

const referenceUrls = z
  .string()
  .default('https://www.google.com/generate_204,https://www.cloudflare.com/cdn-cgi/trace')
  .transform((value) =>
    value
      .split(',')
      .map((url) => url.trim())
      .filter(Boolean),
  )

/**
 * A probe: the uptime checks run from another place. It needs no database,
 * only the ingest's address and its token (Settings, Check locations).
 */
export const probeEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: logLevel,
  /** The ingest of the install this probe checks for: https://ingest.example.com */
  OCTADASH_INGEST_URL: z.url({ protocol: /^https?$/ }),
  OCTADASH_PROBE_TOKEN: z
    .string()
    .regex(/^opb_[A-Za-z0-9_-]{32}$/, 'OCTADASH_PROBE_TOKEN is the opb_... token from the panel'),
  /** Internal port for the probe's health endpoint. */
  PROBE_HEALTH_PORT: z.coerce.number().int().positive().default(4200),
  OCTADASH_UPTIME_ALLOW_PRIVATE: allowPrivate,
  OCTADASH_UPTIME_REFERENCE_URLS: referenceUrls,
})

export const workerEnvSchema = baseEnvSchema
  .extend({
    /** Internal port for the worker health endpoint. */
    WORKER_HEALTH_PORT: z.coerce.number().int().positive().default(4100),
    /** Decrypts the credentials of alert channels. Same value as the panel's. */
    OCTADASH_SECRET: z.string().min(32, 'OCTADASH_SECRET must have at least 32 characters'),
    /** Public URL of the panel, for links in alerts. */
    OCTADASH_URL: z.url(),
    OCTADASH_BEHIND_PROXY: behindProxy,
    VALKEY_URL: valkeyUrl,
    /** Let monitors reach private addresses (localhost, 10.x, 192.168.x). Only for development. */
    OCTADASH_UPTIME_ALLOW_PRIVATE: allowPrivate,
    /**
     * Addresses that prove this server is online, comma separated. Before
     * calling a monitor down the worker reaches one of them, so its own network
     * failing does not read as every product down.
     */
    OCTADASH_UPTIME_REFERENCE_URLS: referenceUrls,
    /**
     * Days data that no area reads yet is kept (the `received` table: Sentry
     * sessions and check-ins, PostHog autocapture, profile updates...).
     */
    OCTADASH_RECEIVED_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    /** Days spans from traces are kept, until each product has its own setting. */
    OCTADASH_TRACE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(14),
    /** Days metric data points are kept, until each product has its own setting. */
    OCTADASH_METRIC_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    /**
     * Most gigabytes kept in file storage. Past it the oldest days go first,
     * counted as `dropped:` rows. 0 means no limit (an external bucket that
     * bills by use, say).
     */
    OCTADASH_STORAGE_LIMIT_GB: z.coerce.number().min(0).default(20),
  })
  .extend(clickhouseEnvSchema.shape)
  // The backup settings too: the worker makes the scheduled backups.
  .extend(backupEnvSchema.shape)
  .transform(dropPorts)

export type BaseEnv = z.infer<typeof baseEnvSchema>
export type BackupEnv = z.infer<typeof backupEnvSchema>
export type WebEnv = z.infer<typeof webEnvSchema>
export type IngestEnv = z.infer<typeof ingestEnvSchema>
export type WorkerEnv = z.infer<typeof workerEnvSchema>
export type ProbeEnv = z.infer<typeof probeEnvSchema>

export class EnvError extends Error {
  override name = 'EnvError'
}

/**
 * Parses environment variables with a schema and fails with one readable message
 * listing every problem, so a misconfigured install says exactly what to fix.
 */
export function parseEnv<T extends z.ZodType>(
  schema: T,
  source: Record<string, string | undefined> = process.env,
): z.infer<T> {
  const result = schema.safeParse(source)
  if (result.success) return result.data
  const lines = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
  throw new EnvError(`Invalid environment configuration:\n${lines.join('\n')}`)
}
