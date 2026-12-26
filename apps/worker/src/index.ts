import { promises as dnsPromises } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { createServer } from 'node:http'
import {
  createLogger,
  decryptSecret,
  OCTADASH_VERSION,
  parseEnv,
  workerEnvSchema,
} from '@octadash/core'
import {
  addSourceAreas,
  areaRetention,
  createClickHouse,
  createDb,
  fileUsage,
  findSourceMap,
  getWatcher,
  hitKey,
  insertErrors,
  insertLogs,
  insertReceived,
  insertUptimeChecks,
  issuePeople,
  listActiveMonitors,
  listDismissedAreas,
  listProjects,
  listSegmentedSurveys,
  listUptimeLocations,
  logRetention,
  orgsWithBundles,
  projectIdsBySlug,
  purgeArtifactBundle,
  readBackupTarget,
  recordDiscarded,
  recordIssueHits,
  recordWatcherPing,
  saveArtifactBundle,
  saveDeploy,
  segmentMembers,
  setMonitorStatus,
  staleArtifactBundles,
  touchArtifactBundles,
} from '@octadash/db'
import {
  createValkey,
  EVENTS_HEARD_KEY,
  ValkeyHeartbeats,
  ValkeyLivePublisher,
  ValkeyProbes,
  ValkeyServicesHeard,
  ValkeyStorageStatus,
  ValkeySurveyAudience,
} from '@octadash/queue'
import { storageFromEnv } from '@octadash/storage'
import {
  checkDns,
  checkPing,
  checkPort,
  checkUrl,
  diagnose,
  gatherEvidence,
} from '@octadash/uptime'
import { assertPublicUrl } from '@octadash/uptime/net'
import { PgBoss } from 'pg-boss'
import { createAlerts, registerAlertJobs } from './alerts'
import { createBackup, verifyBackup } from './backup/run'
import { backupSettings } from './backup/settings'
import { createBackupSchedule, registerBackupScheduleJobs } from './backup-schedule'
import { createCosts, registerCostJobs } from './costs'
import { clickhouseReader, createExports, registerExportJobs } from './exports'
import { registerFileJobs } from './files'
import { createInfra, registerInfraJobs } from './infra'
import { registerJobs } from './jobs'
import { createMoney, registerMoneyJobs } from './money'
import { createPlay, registerPlayJobs } from './play'
import { EventRouter } from './routing'
import { createSearchConsole, registerSearchConsoleJobs } from './search-console'
import { createRdap } from './security-checks'
import { createReleaseKeeper, createSymbolicator, registerSourceMapJobs } from './source-maps'
import { createStoreSales, registerStoreSalesJobs } from './store-sales'
import { createStores, registerStoreJobs } from './stores'
import { createSummaries, registerSummaryJob } from './summary'
import { registerSurveyJobs } from './survey-audience'
import { startUptime, UptimeScheduler } from './uptime'
import { pingUrl, startWatcher, Watcher } from './watcher'
import { startWriters } from './writers'

/**
 * The worker runs everything that is not a request: it writes what the ingest
 * queued in Valkey to ClickHouse, and runs uptime checks, alerts, connector
 * syncs and rollups. Scheduled jobs live in Postgres (pg-boss).
 */
const env = parseEnv(workerEnvSchema)
const log = createLogger('worker', env.LOG_LEVEL)

const boss = new PgBoss({ connectionString: env.DATABASE_URL, application_name: 'octadash-worker' })
boss.on('error', (err) => log.error({ err }, 'pg-boss error'))

const { db, pool } = createDb(env.DATABASE_URL, { max: 5, applicationName: 'octadash-worker' })

const clickhouse = createClickHouse(env.CLICKHOUSE_URL, { applicationName: 'octadash-worker' })
const valkey = createValkey(env.VALKEY_URL, { name: 'octadash-worker' })
valkey.on('error', (err) => log.warn({ err: err.message }, 'valkey connection error'))
// The stream readers block on their connection (XREADGROUP BLOCK); sharing it
// would hold heartbeat reads and live updates behind every wait.
const streams = createValkey(env.VALKEY_URL, { name: 'octadash-worker-streams' })
streams.on('error', (err) => log.warn({ err: err.message }, 'valkey connection error'))
const live = new ValkeyLivePublisher(valkey)
const servicesHeard = new ValkeyServicesHeard(valkey)
const eventsHeard = new ValkeyServicesHeard(valkey, EVENTS_HEARD_KEY)

await boss.start()
await registerJobs(boss, db, log)
const alerts = createAlerts({
  db,
  clickhouse,
  boss,
  secret: env.OCTADASH_SECRET,
  panelUrl: env.OCTADASH_URL,
  live,
  servicesHeard,
  eventsHeard,
  log,
  diagnose: async ({ monitor, reason, ip, status }) => {
    const found = await diagnose(
      monitor.url ?? '',
      { ip: ip ?? null, status: status ?? null, error: reason },
      { controls: env.OCTADASH_UPTIME_REFERENCE_URLS, ownAddresses },
    )
    return { ...found, at: new Date().toISOString() }
  },
  evidence: async (address) => ({ ...(await gatherEvidence(address)) }),
  security: {
    resolver: dnsPromises,
    rdap: createRdap(),
    allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE,
    ownAddresses,
  },
  seo: { allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE },
})
await registerAlertJobs(boss, alerts, log)
await registerSummaryJob(
  boss,
  createSummaries({
    db,
    clickhouse,
    secret: env.OCTADASH_SECRET,
    panelUrl: env.OCTADASH_URL,
    log,
  }),
  log,
)
await registerMoneyJobs(
  boss,
  createMoney({ db, clickhouse, secret: env.OCTADASH_SECRET, log }),
  log,
)
await registerCostJobs(boss, createCosts({ db, secret: env.OCTADASH_SECRET, log }))
await registerInfraJobs(boss, createInfra({ db, secret: env.OCTADASH_SECRET, log, boss, live }))
await registerStoreJobs(boss, createStores({ db, clickhouse, secret: env.OCTADASH_SECRET, log }))
await registerStoreSalesJobs(
  boss,
  createStoreSales({ db, clickhouse, secret: env.OCTADASH_SECRET, log }),
)
await registerPlayJobs(boss, createPlay({ db, clickhouse, secret: env.OCTADASH_SECRET, log }))
const surveyAudience = new ValkeySurveyAudience(valkey)
await registerSurveyJobs(boss, {
  listSurveys: () => listSegmentedSurveys(db),
  members: (survey) => segmentMembers(clickhouse, survey.orgId, survey.segment),
  write: (id, people) => surveyAudience.write(id, people),
  log,
})
await registerSearchConsoleJobs(
  boss,
  createSearchConsole({ db, clickhouse, secret: env.OCTADASH_SECRET, log }),
)
await registerExportJobs(
  boss,
  createExports({
    db,
    read: clickhouseReader(clickhouse),
    secret: env.OCTADASH_SECRET,
    log,
    context: {
      fetch,
      guard: async (url) => {
        await assertPublicUrl(url, env.OCTADASH_UPTIME_ALLOW_PRIVATE)
      },
    },
  }),
)
await registerBackupScheduleJobs(
  boss,
  createBackupSchedule({
    db,
    log,
    settings: async () =>
      backupSettings(
        env,
        (line) => log.info(line),
        await readBackupTarget(db, env.OCTADASH_SECRET),
      ),
    backup: createBackup,
    verify: verifyBackup,
  }),
)
const storageStatus = new ValkeyStorageStatus(valkey)
const files = storageFromEnv(env)
await registerFileJobs(
  boss,
  {
    store: files,
    host: env.STORAGE_ENDPOINT ? new URL(env.STORAGE_ENDPOINT).host : null,
    retentionDays: env.OCTADASH_RECEIVED_RETENTION_DAYS,
    limitBytes: Math.round(env.OCTADASH_STORAGE_LIMIT_GB * 1e9),
    usage: (days) => fileUsage(clickhouse, days),
    insertDropped: (rows) => insertReceived(clickhouse, rows),
    previous: () => storageStatus.read(),
    now: Date.now,
    log,
  },
  (status) => storageStatus.write(status),
)
const router = new EventRouter({
  loadDismissed: (projectIds) => listDismissedAreas(db, projectIds),
  recordDiscarded: (discarded, at) => recordDiscarded(db, discarded, at),
  addSourceAreas: (pairs) => addSourceAreas(db, pairs),
  now: Date.now,
})
const writers = startWriters(
  streams,
  clickhouse,
  router,
  {
    recordHits: async (hits) => {
      const outcomes = await recordIssueHits(db, hits, new Date(), (issueId, since) =>
        issuePeople(clickhouse, issueId, since),
      )
      const fresh = hits.flatMap((hit) => {
        const result = outcomes.get(hitKey(hit.project_id, hit.fingerprint))
        return result?.outcome === 'new'
          ? [
              {
                orgId: hit.org_id,
                projectId: hit.project_id,
                issueId: result.id,
                type: hit.type,
                value: hit.value,
                culprit: hit.culprit,
              },
            ]
          : []
      })
      // A message that fails to plan must never lose the batch of errors.
      if (fresh.length > 0)
        await alerts.onNewIssues(fresh).catch((err: unknown) => {
          log.warn({ err: err instanceof Error ? err.message : err }, 'new issue notice lost')
        })
      return outcomes
    },
    insert: (rows, token) => insertErrors(clickhouse, rows, token),
    ...(files
      ? {
          symbolicate: createSymbolicator({
            store: files,
            orgsWithBundles: (orgIds) => orgsWithBundles(db, orgIds),
            findSourceMap: (orgId, projectId, frame) => findSourceMap(db, orgId, projectId, frame),
            touch: (ids) => touchArtifactBundles(db, ids),
            log,
          }),
        }
      : {}),
    loadRetention: (projectIds) => areaRetention(db, 'errors', projectIds),
    onChange: async (changes) => {
      for (const orgId of new Set(changes.map((change) => change.orgId))) {
        await live.publish(orgId, 'errors').catch(() => {})
      }
    },
  },
  {
    loadRetention: (projectIds) => logRetention(db, projectIds),
    insert: (rows, token) => insertLogs(clickhouse, rows, token),
  },
  { loadRetention: (projectIds) => areaRetention(db, 'events', projectIds) },
  log,
  {
    receivedDays: env.OCTADASH_RECEIVED_RETENTION_DAYS,
    traceDays: env.OCTADASH_TRACE_RETENTION_DAYS,
    metricDays: env.OCTADASH_METRIC_RETENTION_DAYS,
  },
  files && {
    store: files,
    projectIdsBySlug: (orgId, slugs) => projectIdsBySlug(db, orgId, slugs),
    saveBundle: (input) => saveArtifactBundle(db, input),
    keepRelease: createReleaseKeeper({
      projectIds: async (orgId) => (await listProjects(db, orgId)).map((p) => p.id),
      insert: (rows) => insertReceived(clickhouse, rows),
      retentionDays: env.OCTADASH_RECEIVED_RETENTION_DAYS,
    }),
    saveDeploy: (input) => saveDeploy(db, input),
    log,
  },
  servicesHeard,
  eventsHeard,
)
if (files) {
  await registerSourceMapJobs(boss, {
    store: files,
    staleBundles: (days) => staleArtifactBundles(db, days),
    purgeBundle: (id) => purgeArtifactBundle(db, id),
    now: Date.now,
    log,
  })
}
const heartbeats = new ValkeyHeartbeats(valkey)
const uptime = startUptime(
  new UptimeScheduler({
    loadMonitors: () => listActiveMonitors(db),
    check: checkUrl,
    checkPort,
    readPings: (ids) => heartbeats.read(ids),
    readFailures: (ids) => heartbeats.readFailures(ids),
    readStarts: (ids) => heartbeats.readStarts(ids),
    readOutputs: (ids, failed) => heartbeats.readOutputs(ids, failed),
    writeRows: (rows) => insertUptimeChecks(clickhouse, rows),
    setStatus: (id, from, to, at) => setMonitorStatus(db, id, from, to, at),
    onTransition: (transition) => alerts.onTransition(transition),
    onSlow: (event) => alerts.onSlow(event),
    checkDns,
    checkPing,
    onDnsAnswer: (event) => alerts.onDnsAnswer(event),
    isOnline: () => reachesAny(env.OCTADASH_UPTIME_REFERENCE_URLS),
    now: Date.now,
    log,
    allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE,
    probes: new ValkeyProbes(valkey),
    loadLocations: () => listUptimeLocations(db),
  }),
  log,
)
const watcher = startWatcher(
  new Watcher({
    loadUrl: async () => {
      const row = await getWatcher(db)
      return row?.watcher_url ? decryptSecret(row.watcher_url, env.OCTADASH_SECRET) : null
    },
    ping: pingUrl,
    record: async (status, error, at) => {
      await recordWatcherPing(db, status, error, at)
      await live.publish(null, 'watcher').catch(() => {})
    },
    now: Date.now,
    log,
  }),
  log,
)
log.info('worker started')

// Health endpoint for Docker/Coolify. It reports the process state and never queries the database.
let healthy = true
const health = createServer((req, res) => {
  const ok = req.url === '/health' && healthy
  res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      status: ok ? 'ok' : 'unavailable',
      service: 'worker',
      version: OCTADASH_VERSION,
    }),
  )
})
health.listen(env.WORKER_HEALTH_PORT, '0.0.0.0')

async function shutdown(signal: string) {
  log.info({ signal }, 'shutting down')
  healthy = false
  health.close()
  watcher.stop()
  await Promise.all([writers.stop(), uptime.stop(), boss.stop({ graceful: true, timeout: 20_000 })])
  valkey.disconnect()
  streams.disconnect()
  await Promise.all([clickhouse.close(), pool.end()])
  process.exit(0)
}

/** True when any of the addresses answers at all. */
let own: { addresses: Set<string>; at: number } | null = null

/** What the panel's address resolves to: the server Octadash runs on. Cached for an hour. */
async function ownAddresses(): Promise<Set<string>> {
  if (own && Date.now() - own.at < 3_600_000) return own.addresses
  const host = new URL(env.OCTADASH_URL).hostname
  const found = await lookup(host, { all: true }).catch(() => [])
  const addresses = new Set(
    found.map((entry) => entry.address).filter((a) => a !== '127.0.0.1' && a !== '::1'),
  )
  own = { addresses, at: Date.now() }
  return addresses
}

async function reachesAny(urls: string[]): Promise<boolean> {
  if (urls.length === 0) return true
  const attempts = urls.map(async (url) => {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5_000) })
    await res.body?.cancel()
    return true
  })
  return Promise.any(attempts).catch(() => false)
}

process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
