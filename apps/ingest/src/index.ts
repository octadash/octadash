import { serve } from '@hono/node-server'
import { createLogger, ingestEnvSchema, parseEnv } from '@octadash/core'
import {
  allows,
  createDb,
  findApiToken,
  findHeartbeatMonitor,
  findIngestKey,
  findUptimeLocation,
} from '@octadash/db'
import {
  createValkey,
  ValkeyHeartbeats,
  ValkeyIngestUsage,
  ValkeyProbes,
  ValkeySalts,
  ValkeySink,
  ValkeySurveyAudience,
} from '@octadash/queue'
import { storageFromEnv } from '@octadash/storage'
import { createApp } from './app'
import {
  cachedHeartbeatResolver,
  cachedProbeResolver,
  cachedResolver,
  cachedTokenResolver,
} from './keys'
import { createGate } from './limits'

const env = parseEnv(ingestEnvSchema)
const log = createLogger('ingest', env.LOG_LEVEL)

// Postgres is only read to check keys, heartbeat, probe and API tokens, and the answers are cached.
const { db, pool } = createDb(env.DATABASE_URL, { max: 3, applicationName: 'octadash-ingest' })
const valkey = createValkey(env.VALKEY_URL, { name: 'octadash-ingest', failFast: true })
valkey.on('error', (err) => log.warn({ err: err.message }, 'valkey connection error'))
const sink = new ValkeySink(valkey, { maxPending: env.OCTADASH_INGEST_QUEUE_MAX })
const files = storageFromEnv(env)
const probes = new ValkeyProbes(valkey)
// Items taken and refused per organization and month, written every few seconds.
const usage = new ValkeyIngestUsage(valkey)
const flushUsage = setInterval(() => {
  usage.flush().catch((err) => log.warn({ err: err.message }, 'ingest usage not written yet'))
}, 5_000)
flushUsage.unref()
usage
  .writeDefaultRate(env.OCTADASH_INGEST_RATE_LIMIT)
  .catch((err) => log.warn({ err: err.message }, 'default rate not shared with the panel'))
if (!files) log.warn('no file storage set (STORAGE_*): items over 1 MB are counted, not kept')

const app = createApp({
  sink,
  keys: cachedResolver((publicKey) => findIngestKey(db, publicKey)),
  heartbeats: {
    resolver: cachedHeartbeatResolver((token) => findHeartbeatMonitor(db, token)),
    store: new ValkeyHeartbeats(valkey),
  },
  salts: new ValkeySalts(valkey),
  files,
  tokens: cachedTokenResolver(async (token) => {
    const found = await findApiToken(db, token, { markUsed: false })
    return found && { orgId: found.orgId, canUpload: allows(found.scopes, 'errors', 'write') }
  }),
  probes: {
    resolver: cachedProbeResolver((token) => findUptimeLocation(db, token)),
    targets: () => probes.readTargets(),
    push: (location, results) => probes.push(location, results),
  },
  surveyAudience: new ValkeySurveyAudience(valkey),
  gate: createGate({ defaultRate: env.OCTADASH_INGEST_RATE_LIMIT, usage }),
  onError: (err) => log.error({ err }, 'request failed'),
})

const server = serve({ fetch: app.fetch, port: env.PORT, hostname: '0.0.0.0' }, (info) => {
  log.info({ port: info.port }, 'ingest listening')
})

function shutdown(signal: string) {
  log.info({ signal }, 'shutting down')
  server.close(async () => {
    clearInterval(flushUsage)
    await usage.flush().catch(() => {})
    sink.stop()
    valkey.disconnect()
    await pool.end()
    process.exit(0)
  })
  setTimeout(() => process.exit(1), 10_000).unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
