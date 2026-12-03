#!/usr/bin/env node
/**
 * Load test for the ingest: sends product events (PostHog batch), errors
 * (Sentry store) and logs (OpenTelemetry JSON) at a steady rate, the way real
 * apps do, and reports what was accepted and how fast. With CLICKHOUSE_URL and
 * the product id it also waits until the worker stored everything, so the
 * result is end to end: received, queued and written.
 *
 *   node scripts/load-test.mjs --ingest http://localhost:4000 --key <public key> \
 *     --rate 500 --duration 60 [--mix events=70,errors=10,logs=20] [--batch 20] \
 *     [--clickhouse http://user:pass@localhost:8123/octadash --project <product id>]
 *
 * Use a product made only for the test: it fills that product with fake data.
 * Never point it at an install people rely on. Only Node is needed.
 */
import { parseArgs } from 'node:util'

const { values: opts } = parseArgs({
  options: {
    ingest: { type: 'string', default: process.env.OCTADASH_INGEST_URL ?? 'http://localhost:4000' },
    key: { type: 'string', default: process.env.OCTADASH_KEY },
    rate: { type: 'string', default: '200' },
    duration: { type: 'string', default: '60' },
    batch: { type: 'string', default: '20' },
    mix: { type: 'string', default: 'events=70,errors=10,logs=20' },
    concurrency: { type: 'string', default: '64' },
    clickhouse: { type: 'string', default: process.env.CLICKHOUSE_URL },
    project: { type: 'string', default: process.env.OCTADASH_PROJECT_ID },
    'drain-timeout': { type: 'string', default: '600' },
    json: { type: 'boolean', default: false },
  },
})

if (!opts.key) {
  console.error('Missing --key: the public key of a product made for the test.')
  process.exit(2)
}

const ingest = opts.ingest.replace(/\/+$/, '')
/** Items per second, across every kind. */
const rate = Number(opts.rate)
const duration = Number(opts.duration)
const batchSize = Math.max(1, Number(opts.batch))
const concurrency = Math.max(1, Number(opts.concurrency))
const mix = Object.fromEntries(
  opts.mix.split(',').map((part) => {
    const [kind, share] = part.split('=')
    return [kind.trim(), Number(share)]
  }),
)
const KINDS = ['events', 'errors', 'logs'].filter((kind) => mix[kind] > 0)
const totalShare = KINDS.reduce((sum, kind) => sum + mix[kind], 0)
const runId = `load-${Date.now().toString(36)}`

const PAGES = ['/', '/pricing', '/docs', '/blog/launch', '/sign-up', '/app', '/app/settings']
const EVENTS = ['$pageview', '$pageview', '$pageview', 'signed_up', 'clicked_buy', '$autocapture']
const pick = (list) => list[Math.floor(Math.random() * list.length)]
const nowIso = () => new Date().toISOString()

/** What one request carries, for each kind: a batch of `n` items. */
const requests = {
  events: (n) => ({
    url: `${ingest}/batch/`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      api_key: opts.key,
      batch: Array.from({ length: n }, () => {
        const page = pick(PAGES)
        return {
          event: pick(EVENTS),
          timestamp: nowIso(),
          properties: {
            distinct_id: `${runId}-${Math.floor(Math.random() * 5000)}`,
            $session_id: `${runId}-s${Math.floor(Math.random() * 2000)}`,
            $current_url: `https://example.com${page}`,
            $pathname: page,
            $browser: pick(['Chrome', 'Safari', 'Firefox']),
            $os: pick(['Mac OS X', 'Windows', 'iOS', 'Android']),
            $referrer: pick([
              '$direct',
              'https://www.google.com/',
              'https://news.ycombinator.com/',
            ]),
            load_test: runId,
          },
        }
      }),
    }),
  }),
  // Sentry's store endpoint takes one event per request, as SDKs send them.
  errors: () => ({
    url: `${ingest}/api/1/store/?sentry_key=${encodeURIComponent(opts.key)}`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      event_id: crypto.randomUUID().replaceAll('-', ''),
      timestamp: Date.now() / 1000,
      platform: 'javascript',
      level: 'error',
      environment: 'load-test',
      exception: {
        values: [
          {
            type: pick(['TypeError', 'RangeError', 'FetchError']),
            value: `Load test failure ${Math.floor(Math.random() * 40)}`,
            stacktrace: {
              frames: [
                { filename: 'app/checkout.js', function: 'pay', lineno: 42, colno: 7 },
                { filename: 'app/cart.js', function: 'total', lineno: 12, colno: 3 },
              ],
            },
          },
        ],
      },
      tags: { load_test: runId },
    }),
  }),
  logs: (n) => ({
    url: `${ingest}/v1/logs`,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.key}` },
    body: JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: 'load-test-api' } }],
          },
          scopeLogs: [
            {
              logRecords: Array.from({ length: n }, () => ({
                timeUnixNano: String(BigInt(Date.now()) * 1_000_000n),
                severityText: pick(['INFO', 'INFO', 'INFO', 'WARN', 'ERROR']),
                body: {
                  stringValue: `GET ${pick(PAGES)} answered in ${Math.floor(Math.random() * 400)} ms`,
                },
                attributes: [{ key: 'load_test', value: { stringValue: runId } }],
              })),
            },
          ],
        },
      ],
    }),
  }),
}

/** Items one request of each kind carries. */
const perRequest = { events: batchSize, errors: 1, logs: batchSize }

const stats = Object.fromEntries(
  KINDS.map((kind) => [
    kind,
    { requests: 0, items: 0, accepted: 0, full: 0, failed: 0, latencies: [], statuses: {} },
  ]),
)

async function send(kind) {
  const n = perRequest[kind]
  const { url, headers, body } = requests[kind](n)
  const s = stats[kind]
  const started = performance.now()
  try {
    const response = await fetch(url, { method: 'POST', headers, body })
    await response.arrayBuffer()
    s.latencies.push(performance.now() - started)
    s.requests += 1
    s.items += n
    s.statuses[response.status] = (s.statuses[response.status] ?? 0) + 1
    if (response.ok) s.accepted += n
    else if (response.status === 429) s.full += n
    else s.failed += n
  } catch {
    s.requests += 1
    s.items += n
    s.failed += n
    s.statuses.network = (s.statuses.network ?? 0) + 1
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

/** Requests per second for each kind, so the items add up to `rate` in the given mix. */
const requestRate = Object.fromEntries(
  KINDS.map((kind) => [kind, (rate * mix[kind]) / totalShare / perRequest[kind]]),
)

async function run() {
  const inFlight = new Set()
  let dropped = 0
  const start = performance.now()
  const sent = Object.fromEntries(KINDS.map((kind) => [kind, 0]))
  while (performance.now() - start < duration * 1000) {
    const elapsed = (performance.now() - start) / 1000
    for (const kind of KINDS) {
      // Open model: requests leave on schedule whether or not earlier ones answered.
      while (sent[kind] < elapsed * requestRate[kind]) {
        sent[kind] += 1
        if (inFlight.size >= concurrency * 8) {
          dropped += 1
          continue
        }
        const promise = send(kind).finally(() => inFlight.delete(promise))
        inFlight.add(promise)
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  await Promise.all(inFlight)
  const sendSeconds = (performance.now() - start) / 1000
  return { sendSeconds, dropped }
}

/** Rows stored for this product, per table. The run counts the growth from before it began. */
async function stored() {
  const url = new URL(opts.clickhouse)
  const auth =
    url.username || url.password
      ? `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`
      : undefined
  const database = url.pathname.replace(/^\//, '') || 'default'
  const base = `${url.protocol}//${url.host}/`
  // Clicks and other events that are not product events are kept in `received`.
  const tables = {
    events:
      "(SELECT project_id FROM events UNION ALL SELECT project_id FROM received WHERE kind LIKE 'posthog.%')",
    errors: 'errors',
    logs: 'logs',
  }
  const out = {}
  for (const kind of KINDS) {
    const query = `SELECT count() FROM ${tables[kind]} WHERE project_id = {project:UUID} FORMAT TabSeparated`
    const params = new URLSearchParams({ database, param_project: opts.project })
    const response = await fetch(`${base}?${params}`, {
      method: 'POST',
      headers: auth ? { authorization: auth } : {},
      body: query,
    })
    if (!response.ok) throw new Error(`ClickHouse: ${response.status} ${await response.text()}`)
    out[kind] = Number((await response.text()).trim())
  }
  return out
}

async function drain(before, sendEnd) {
  const expected = Object.fromEntries(
    KINDS.map((kind) => [kind, before[kind] + stats[kind].accepted]),
  )
  const limit = Date.now() + Number(opts['drain-timeout']) * 1000
  let last
  while (Date.now() < limit) {
    last = await stored()
    if (KINDS.every((kind) => last[kind] >= expected[kind])) {
      return { seconds: (Date.now() - sendEnd) / 1000, stored: last, expected, complete: true }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  return { seconds: (Date.now() - sendEnd) / 1000, stored: last, expected, complete: false }
}

const counting = Boolean(opts.clickhouse && opts.project)
const before = counting ? await stored() : undefined
const result = await run()
const sendEnd = Date.now()
const report = {
  run: runId,
  target: { itemsPerSecond: rate, seconds: duration, mix, batch: batchSize },
  sendSeconds: Number(result.sendSeconds.toFixed(1)),
  notSentClientBusy: result.dropped,
  kinds: Object.fromEntries(
    KINDS.map((kind) => {
      const s = stats[kind]
      const sorted = [...s.latencies].sort((a, b) => a - b)
      return [
        kind,
        {
          requests: s.requests,
          items: s.items,
          accepted: s.accepted,
          queueFull: s.full,
          failed: s.failed,
          acceptedPerSecond: Number((s.accepted / result.sendSeconds).toFixed(1)),
          ms: {
            p50: Math.round(percentile(sorted, 50)),
            p95: Math.round(percentile(sorted, 95)),
            p99: Math.round(percentile(sorted, 99)),
          },
          statuses: s.statuses,
        },
      ]
    }),
  ),
}
const accepted = KINDS.reduce((sum, kind) => sum + stats[kind].accepted, 0)
report.acceptedPerSecond = Number((accepted / result.sendSeconds).toFixed(1))

if (counting) report.drain = await drain(before, sendEnd)

if (opts.json) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`Run ${runId}: ${rate} items/s for ${duration} s (${opts.mix}, batch ${batchSize})`)
  console.log(`Accepted ${accepted} items, ${report.acceptedPerSecond}/s`)
  for (const kind of KINDS) {
    const k = report.kinds[kind]
    console.log(
      `  ${kind.padEnd(7)} ${String(k.accepted).padStart(8)} accepted  ${String(k.queueFull).padStart(6)} queue full  ${String(k.failed).padStart(6)} failed  p50 ${k.ms.p50} ms  p95 ${k.ms.p95} ms  p99 ${k.ms.p99} ms`,
    )
  }
  if (result.dropped > 0) {
    console.log(`  ${result.dropped} requests not sent: this machine could not keep up`)
  }
  if (report.drain) {
    const d = report.drain
    console.log(
      d.complete
        ? `Stored everything ${d.seconds.toFixed(1)} s after sending stopped`
        : `Not all stored after ${d.seconds.toFixed(0)} s: ${JSON.stringify(d.stored)} of ${JSON.stringify(d.expected)}`,
    )
  }
}
