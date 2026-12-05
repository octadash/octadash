import { createServer } from 'node:http'
import { createLogger, OCTADASH_VERSION, parseEnv, probeEnvSchema } from '@octadash/core'
import { checkPort, checkUrl, type ProbeResult, type ProbeTarget } from '@octadash/uptime'
import { ProbeRunner } from './runner'

/**
 * A probe checks the install's monitors from another place (another server,
 * city or cloud) and sends the results to its ingest. It needs no database:
 * only OCTADASH_INGEST_URL and the OCTADASH_PROBE_TOKEN made in Settings,
 * Check locations.
 */
const env = parseEnv(probeEnvSchema)
const log = createLogger('probe', env.LOG_LEVEL)
const base = env.OCTADASH_INGEST_URL.replace(/\/+$/, '')
const headers = {
  authorization: `Bearer ${env.OCTADASH_PROBE_TOKEN}`,
  'user-agent': `OctadashProbe/${OCTADASH_VERSION}`,
}

let lastAnswer: number | null = null

const runner = new ProbeRunner({
  async fetchTargets(version) {
    const res = await fetch(`${base}/o/v1/probe/monitors`, {
      headers: version ? { ...headers, 'if-none-match': `"${version}"` } : headers,
      signal: AbortSignal.timeout(15_000),
    })
    if (res.status === 304) {
      lastAnswer = Date.now()
      return null
    }
    if (res.status === 401) throw new Error('the ingest does not know this probe token')
    if (!res.ok) throw new Error(`the ingest answered HTTP ${res.status}`)
    lastAnswer = Date.now()
    return (await res.json()) as { version: string; monitors: ProbeTarget[] }
  },
  async send(results: ProbeResult[]) {
    const res = await fetch(`${base}/o/v1/probe/results`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ results }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`the ingest answered HTTP ${res.status}`)
    lastAnswer = Date.now()
  },
  check: checkUrl,
  checkPort,
  isOnline: () => reachesAny(env.OCTADASH_UPTIME_REFERENCE_URLS),
  now: Date.now,
  log,
  allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE,
})

const safely = (name: string, fn: () => Promise<void> | void) => () => {
  Promise.resolve()
    .then(fn)
    .catch((err: unknown) =>
      log.error({ err: err instanceof Error ? err.message : err }, `${name} failed`),
    )
}
const refresh = safely('reading the monitors', async () => {
  const before = runner.size
  await runner.refresh()
  if (runner.size !== before) log.info({ monitors: runner.size }, 'monitors to check')
})
const timers = [
  setInterval(refresh, 30_000),
  setInterval(
    safely('tick', () => runner.tick()),
    1_000,
  ),
  setInterval(
    safely('sending results', () => runner.flush()),
    5_000,
  ),
]
refresh()
log.info({ ingest: base }, 'probe started')

// Healthy while the ingest answered in the last 3 minutes (or the probe just started).
const startedAt = Date.now()
const health = createServer((req, res) => {
  const recent = (lastAnswer ?? startedAt) > Date.now() - 180_000
  const ok = req.url === '/health' && recent
  res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      status: ok ? 'ok' : 'unavailable',
      service: 'probe',
      version: OCTADASH_VERSION,
    }),
  )
})
health.listen(env.PROBE_HEALTH_PORT, '0.0.0.0')

async function shutdown(signal: string) {
  log.info({ signal }, 'shutting down')
  for (const timer of timers) clearInterval(timer)
  health.close()
  await runner.drain()
  await runner.flush()
  process.exit(0)
}

process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

async function reachesAny(urls: string[]): Promise<boolean> {
  if (urls.length === 0) return true
  const attempts = urls.map(async (url) => {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5_000) })
    await res.body?.cancel()
    return true
  })
  return Promise.any(attempts).catch(() => false)
}
