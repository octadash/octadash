import { afterAll, describe, expect, it } from 'vitest'
import { bucketSql, bucketTimes } from './buckets'
import { createClickHouse, parseClickHouseUrl } from './client'
import { containerUsage, usageOf } from './containers'
import { crashFreeRate, crashFreeSessions } from './crash-free'
import { databaseUsage, slowQueries } from './databases'
import { insertErrors } from './errors'
import { insertEvents, toClickHouseTime } from './events'
import { insertLogs } from './logs'
import { insertMetrics } from './metrics'
import { migrateClickHouse } from './migrate'
import { fileUsage, insertReceived } from './received'
import { diskTrends, hoursUntilFull, serverUsage } from './servers'
import { productServices, serviceNormals } from './services'
import { sourceActivity } from './sources'
import { insertSpans } from './spans'
import {
  fillSeries,
  goalConversions,
  goalPattern,
  lastPageview,
  onlineNow,
  trafficBreakdown,
  trafficDistinct,
  trafficEngagement,
  trafficLists,
  trafficReturning,
  trafficSeries,
  trafficSeriesByProduct,
  trafficSummary,
  trafficTotalsAndSeries,
  webVitals,
} from './traffic'
import { TV_SLOTS, tvActivity } from './tv'
import {
  insertUptimeChecks,
  locationsLastSeen,
  monitorChecks,
  monitorStats,
  placesNow,
  responseSeries,
  uptimeHistory,
  uptimeTotals,
} from './uptime'

const url = process.env.CLICKHOUSE_URL

describe('parseClickHouseUrl', () => {
  it('reads credentials and the database from the path', () => {
    expect(parseClickHouseUrl('http://oc%40dash:p%2Fw@clickhouse:8123/octadash')).toEqual({
      url: 'http://clickhouse:8123',
      username: 'oc@dash',
      password: 'p/w',
      database: 'octadash',
    })
    expect(parseClickHouseUrl('https://ch.example.com').database).toBe('octadash')
    expect(() => parseClickHouseUrl('http://h:8123/bad-name;drop')).toThrow()
  })
})

describe.skipIf(!url)('clickhouse (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  const org = '00000000-0000-4000-8000-0000000000c1'

  afterAll(async () => {
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` }).catch(() => {})
    await client
      .command({ query: `DELETE FROM uptime_checks WHERE org_id = '${org}'` })
      .catch(() => {})
    await client.command({ query: `DELETE FROM received WHERE org_id = '${org}'` }).catch(() => {})
    await client.command({ query: `DELETE FROM spans WHERE org_id = '${org}'` }).catch(() => {})
    await client.command({ query: `DELETE FROM metrics WHERE org_id = '${org}'` }).catch(() => {})
    await client.command({ query: `DELETE FROM logs WHERE org_id = '${org}'` }).catch(() => {})
    await client.command({ query: `DELETE FROM errors WHERE org_id = '${org}'` }).catch(() => {})
    await client.close()
  })

  it('applies migrations once', async () => {
    await migrateClickHouse(url ?? '')
    expect(await migrateClickHouse(url ?? '')).toEqual([])
    const tables = await (
      await client.query({ query: 'SHOW TABLES', format: 'JSONEachRow' })
    ).json<{ name: string }>()
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['events', 'uptime_checks', 'octadash_migration']),
    )
  })

  it('writes events and ignores a retried batch with the same token', async () => {
    const now = toClickHouseTime(new Date())
    const row = {
      org_id: org,
      project_id: '00000000-0000-4000-8000-0000000000c2',
      source_id: '00000000-0000-4000-8000-0000000000c3',
      uuid: crypto.randomUUID(),
      timestamp: now,
      received_at: now,
      event: 'pageview',
      distinct_id: 'u1',
      session_id: '',
      properties: '{"path":"/"}',
    }
    const token = `test:${row.uuid}`
    await insertEvents(client, [row], token)
    await insertEvents(client, [row], token)
    const result = await (
      await client.query({
        query: 'SELECT count() AS n FROM events WHERE org_id = {org:UUID}',
        query_params: { org },
        format: 'JSONEachRow',
      })
    ).json<{ n: string }>()
    expect(Number(result[0]?.n)).toBe(1)
  })
  it('keeps received data with its retention, once per retried batch', async () => {
    const now = toClickHouseTime(new Date())
    const row = {
      org_id: org,
      project_id: '00000000-0000-4000-8000-0000000000c2',
      source_id: '00000000-0000-4000-8000-0000000000c3',
      kind: 'sentry.session',
      timestamp: now,
      received_at: now,
      payload: '{"body":{"status":"ok"}}',
      encoding: 'json' as const,
      bytes: 17,
      masked: 0,
      retention_days: 30,
    }
    const token = `test:received:${now}`
    await insertReceived(client, [row, { ...row, kind: 'dropped:sentry.attachment' }], token)
    await insertReceived(client, [row, { ...row, kind: 'dropped:sentry.attachment' }], token)
    const result = await (
      await client.query({
        query: 'SELECT kind, retention_days FROM received WHERE org_id = {org:UUID} ORDER BY kind',
        query_params: { org },
        format: 'JSONEachRow',
      })
    ).json<{ kind: string; retention_days: number }>()
    expect(result).toEqual([
      { kind: 'dropped:sentry.attachment', retention_days: 30 },
      { kind: 'sentry.session', retention_days: 30 },
    ])
  })

  it('sums the files each product keeps per day', async () => {
    const fileOrg = '00000000-0000-4000-8000-0000000000f1'
    const project = '00000000-0000-4000-8000-0000000000f2'
    const at = (iso: string) => toClickHouseTime(new Date(iso))
    const file = (received: string, bytes: number) => ({
      org_id: fileOrg,
      project_id: project,
      source_id: '00000000-0000-4000-8000-0000000000f3',
      kind: 'sentry.attachment',
      timestamp: at(received),
      received_at: at(received),
      payload: JSON.stringify({ file: { key: 'files/x', bytes, content_type: 'text/plain' } }),
      encoding: 'file' as const,
      bytes: bytes + 1,
      masked: 0,
      retention_days: 30,
    })
    const day = new Date().toISOString().slice(0, 10)
    await insertReceived(client, [
      file(`${day}T01:00:00Z`, 100),
      file(`${day}T02:00:00Z`, 50),
      { ...file(`${day}T03:00:00Z`, 999), encoding: 'json' },
    ])
    const usage = (await fileUsage(client, [day])).filter((row) => row.org_id === fileOrg)
    expect(usage).toEqual([{ day, org_id: fileOrg, project_id: project, files: 2, bytes: 150 }])
    expect(await fileUsage(client, [])).toEqual([])
  })

  it('keeps spans with nanosecond times and finds them by trace', async () => {
    await insertSpans(client, [
      {
        org_id: org,
        project_id: '00000000-0000-4000-8000-0000000000c2',
        source_id: '00000000-0000-4000-8000-0000000000c3',
        timestamp: '2026-11-28 12:00:00.123456789',
        duration_ns: 250_000_000,
        trace_id: 'a'.repeat(32),
        span_id: 'b'.repeat(16),
        parent_span_id: '',
        trace_state: '',
        name: 'GET /orders',
        kind: 'server',
        service: 'api',
        scope: '',
        scope_version: '',
        status_code: 'ok',
        status_message: '',
        attributes: { 'http.route': '/orders' },
        resource: { 'service.name': 'api' },
        events: '[]',
        links: '[]',
        dropped: 0,
        masked: 0,
        retention_days: 3650,
      },
    ])
    const result = await (
      await client.query({
        query: `SELECT name, toString(timestamp) AS at, attributes['http.route'] AS route
          FROM spans WHERE org_id = {org:UUID} AND trace_id = {trace:String}`,
        query_params: { org, trace: 'a'.repeat(32) },
        format: 'JSONEachRow',
      })
    ).json<{ name: string; at: string; route: string }>()
    expect(result).toEqual([
      { name: 'GET /orders', at: '2026-11-28 12:00:00.123456789', route: '/orders' },
    ])
  })

  it('keeps metric points of every type', async () => {
    const base = {
      org_id: org,
      project_id: '00000000-0000-4000-8000-0000000000c2',
      source_id: '00000000-0000-4000-8000-0000000000c3',
      timestamp: '2026-11-28 12:00:00.000000001',
      start_timestamp: '2026-11-28 11:59:00.000000000',
      description: '',
      unit: 'ms',
      temporality: 'delta',
      is_monotonic: 0,
      service: 'api',
      scope: '',
      attributes: {},
      resource: {},
      value: null,
      count: 0,
      sum: null,
      min: null,
      max: null,
      bucket_counts: [],
      explicit_bounds: [],
      extra: '',
      flags: 0,
      masked: 0,
      // The dates here are fixed: kept long enough for the rows to outlive them.
      retention_days: 3650,
    }
    await insertMetrics(client, [
      { ...base, name: 'cpu', type: 'gauge', value: 0.5 },
      {
        ...base,
        name: 'latency',
        type: 'histogram',
        count: 3,
        sum: 300,
        min: 50,
        max: 200,
        bucket_counts: [1, 2],
        explicit_bounds: [100],
      },
    ])
    const result = await (
      await client.query({
        query: `SELECT name, value, count, bucket_counts FROM metrics
          WHERE org_id = {org:UUID} ORDER BY name`,
        query_params: { org },
        format: 'JSONEachRow',
      })
    ).json<{ name: string; value: number | null; count: string; bucket_counts: string[] }>()
    expect(
      result.map((r) => [r.name, r.value, Number(r.count), r.bucket_counts.map(Number)]),
    ).toEqual([
      ['cpu', 0.5, 0, []],
      ['latency', null, 3, [1, 2]],
    ])
  })

  it('sums up uptime checks per monitor', async () => {
    const project = '00000000-0000-4000-8000-0000000000c2'
    const monitor = crypto.randomUUID()
    const other = crypto.randomUUID()
    const at = (minutesAgo: number) => toClickHouseTime(new Date(Date.now() - minutesAgo * 60_000))
    const base = { org_id: org, project_id: project, error: '', cert_days: null }
    await insertUptimeChecks(client, [
      {
        ...base,
        monitor_id: monitor,
        timestamp: at(3),
        up: 1,
        status_code: 200,
        duration_ms: 100,
        cert_days: 40,
      },
      { ...base, monitor_id: monitor, timestamp: at(2), up: 1, status_code: 200, duration_ms: 300 },
      {
        ...base,
        monitor_id: monitor,
        timestamp: at(1),
        up: 0,
        status_code: 503,
        duration_ms: 50,
        error: 'HTTP 503',
      },
      { ...base, monitor_id: other, timestamp: at(1), up: 1, status_code: 200, duration_ms: 10 },
    ])
    const stats = await monitorStats(client, org, [monitor, crypto.randomUUID()])
    expect(stats.size).toBe(1)
    const s = stats.get(monitor)
    expect(s).toMatchObject({
      checks: 3,
      lastUp: false,
      lastError: 'HTTP 503',
      certDays: 40,
      medianRunMs: null,
      lastRunMs: null,
      medianMs: 200,
    })
    expect(s?.uptime).toBeCloseTo(2 / 3)
    const checks = await monitorChecks(client, org, monitor, new Date(0), new Date())
    expect(checks.map((c) => [c.up, c.statusCode, c.error])).toEqual([
      [true, 200, ''],
      [true, 200, ''],
      [false, 503, 'HTTP 503'],
    ])
    expect(Math.abs((s?.lastAt?.getTime() ?? 0) - (Date.now() - 60_000))).toBeLessThan(5_000)
  })

  it("keeps other places' checks apart: the numbers read this server's, places read all", async () => {
    const project = '00000000-0000-4000-8000-0000000000c2'
    const monitor = crypto.randomUUID()
    const place = crypto.randomUUID()
    const at = (minutesAgo: number) => toClickHouseTime(new Date(Date.now() - minutesAgo * 60_000))
    const base = {
      org_id: org,
      project_id: project,
      monitor_id: monitor,
      cert_days: null,
      duration_ms: 90,
    }
    await insertUptimeChecks(client, [
      { ...base, timestamp: at(2), up: 1, status_code: 200, error: '' },
      { ...base, timestamp: at(1), up: 1, status_code: 200, error: '' },
      { ...base, timestamp: at(2), up: 0, status_code: 503, error: 'HTTP 503', location: place },
      { ...base, timestamp: at(1), up: 0, status_code: 503, error: 'HTTP 503', location: place },
    ])
    const stats = await monitorStats(client, org, [monitor])
    expect(stats.get(monitor)).toMatchObject({ checks: 2, uptime: 1, lastUp: true })
    const places = await placesNow(client, org, [monitor])
    const byPlace = Object.fromEntries(
      (places.get(monitor) ?? []).map((p) => [p.location, [p.up, p.error]]),
    )
    expect(byPlace).toEqual({ '': [true, ''], [place]: [false, 'HTTP 503'] })
    const seen = await locationsLastSeen(client)
    expect(Math.abs((seen.get(place)?.getTime() ?? 0) - (Date.now() - 60_000))).toBeLessThan(5_000)
  })

  it('counts the screens of an app as views and its pages as screens', async () => {
    // An organization of its own: the other Traffic tests count every product of theirs.
    const appOrg = crypto.randomUUID()
    const app = crypto.randomUUID()
    const day = new Date('2026-11-21T00:00:00Z')
    const at = (minutes: number) => toClickHouseTime(new Date(day.getTime() + minutes * 60_000))
    const screen = (visitor: string, path: string, minutes: number) => ({
      org_id: appOrg,
      project_id: app,
      source_id: crypto.randomUUID(),
      uuid: crypto.randomUUID(),
      timestamp: at(minutes),
      received_at: at(minutes),
      event: '$screen',
      distinct_id: '',
      session_id: 's1',
      properties: '{}',
      visitor_id: visitor,
      path,
      host: 'com.example.app',
      os: 'iOS',
      device: 'mobile',
      is_bot: 0,
    })
    await insertEvents(client, [
      screen('i1', 'Home', 1),
      screen('i1', 'Settings', 2),
      screen('i2', 'Home', 3),
      { ...screen('i2', '', 4), event: 'item_saved' },
    ])
    const scope = {
      orgId: appOrg,
      projectIds: [app],
      from: day,
      to: new Date(day.getTime() + 86_400_000),
    }
    expect(await trafficSummary(client, scope)).toEqual({ pageviews: 3, visitors: 2, bots: 0 })
    expect(await trafficBreakdown(client, scope, 'page')).toEqual([
      { value: 'Home', pageviews: 2, visitors: 2 },
      { value: 'Settings', pageviews: 1, visitors: 1 },
    ])
  })

  it('reads bounces, exit pages and time on page', async () => {
    const siteOrg = crypto.randomUUID()
    const site = crypto.randomUUID()
    const day = new Date('2026-11-22T00:00:00Z')
    const at = (minutes: number) => toClickHouseTime(new Date(day.getTime() + minutes * 60_000))
    const row = (event: string, visitor: string, path: string, minutes: number, props = {}) => ({
      org_id: siteOrg,
      project_id: site,
      source_id: crypto.randomUUID(),
      uuid: crypto.randomUUID(),
      timestamp: at(minutes),
      received_at: at(minutes),
      event,
      distinct_id: '',
      session_id: '',
      properties: JSON.stringify(props),
      visitor_id: visitor,
      path,
      is_bot: 0,
    })
    await insertEvents(client, [
      row('$pageview', 'a', '/', 1),
      // The tab hid twice: the second leave has the whole time.
      row('$pageleave', 'a', '/', 2, { $view_id: 'v1', $duration_ms: 30_000 }),
      row('$pageleave', 'a', '/', 3, { $view_id: 'v1', $duration_ms: 45_000 }),
      row('$pageview', 'a', '/pricing', 3),
      row('$pageleave', 'a', '/pricing', 4, { $view_id: 'v2', $duration_ms: 20_000 }),
      row('$pageview', 'b', '/', 5),
      // PostHog's leave: seconds, no view id.
      row('$pageleave', 'b', '/', 6, { $prev_pageview_duration: 15 }),
      { ...row('$pageview', 'c', '/', 7), is_bot: 1 },
    ])
    const scope = {
      orgId: siteOrg,
      projectIds: [site],
      from: day,
      to: new Date(day.getTime() + 86_400_000),
    }
    expect(await trafficSummary(client, scope)).toEqual({ pageviews: 3, visitors: 2, bots: 1 })
    expect(await trafficEngagement(client, scope)).toEqual({
      visits: 2,
      bounces: 1,
      timedViews: 3,
      viewMs: 80_000,
    })
    expect(await trafficBreakdown(client, scope, 'exit')).toEqual([
      { value: '/pricing', pageviews: 2, visitors: 1, bounce: 0 },
      { value: '/', pageviews: 1, visitors: 1, bounce: 1 },
    ])
    expect(await trafficBreakdown(client, scope, 'entry')).toEqual([
      { value: '/', pageviews: 3, visitors: 2, bounce: 0.5 },
    ])
    expect(await trafficBreakdown(client, scope, 'page')).toEqual([
      { value: '/', pageviews: 2, visitors: 2, seconds: 30 },
      { value: '/pricing', pageviews: 1, visitors: 1, seconds: 20 },
    ])
    expect(
      await trafficSummary(client, { ...scope, filters: [{ dimension: 'exit', value: '/' }] }),
    ).toMatchObject({ pageviews: 1, visitors: 1 })
  })

  it('reads web vitals per page view, from the script and from PostHog', async () => {
    const siteOrg = crypto.randomUUID()
    const site = crypto.randomUUID()
    const day = new Date('2026-11-22T00:00:00Z')
    const at = (minutes: number) => toClickHouseTime(new Date(day.getTime() + minutes * 60_000))
    const row = (path: string, minutes: number, props: Record<string, unknown>, device = '') => ({
      org_id: siteOrg,
      project_id: site,
      source_id: crypto.randomUUID(),
      uuid: crypto.randomUUID(),
      timestamp: at(minutes),
      received_at: at(minutes),
      event: '$web_vitals',
      distinct_id: '',
      session_id: 's1',
      properties: JSON.stringify(props),
      visitor_id: 'a',
      path,
      device,
      is_bot: 0,
    })
    await insertEvents(client, [
      // One view sent twice: the second has a larger INP; it counts once.
      row('/', 1, { $view_id: 'v1', $web_vitals_LCP_value: 1200, $web_vitals_INP_value: 80 }),
      row('/', 2, { $view_id: 'v1', $web_vitals_LCP_value: 1200, $web_vitals_INP_value: 300 }),
      row('/', 3, { $view_id: 'v2', $web_vitals_LCP_value: 5000, $web_vitals_CLS_value: 0.3 }),
      row('/pricing', 4, { $view_id: 'v3', $web_vitals_LCP_value: 3000 }, 'mobile'),
      // PostHog's: no view id, each event its own sample.
      row('/pricing', 5, { $web_vitals_LCP_value: 2000, $web_vitals_FCP_value: 900 }),
      { ...row('/', 6, { $view_id: 'v9', $web_vitals_LCP_value: 9000 }), is_bot: 1 },
    ])
    const scope = {
      orgId: siteOrg,
      projectIds: [site],
      from: day,
      to: new Date(day.getTime() + 86_400_000),
    }
    const vitals = await webVitals(client, scope)
    expect(vitals.views).toBe(4)
    expect(vitals.vitals.LCP).toMatchObject({ samples: 4, good: 2, improve: 1, poor: 1 })
    expect(vitals.vitals.INP).toMatchObject({ p75: 300, samples: 1, improve: 1 })
    expect(vitals.vitals.CLS).toMatchObject({ samples: 1, poor: 1 })
    expect(vitals.vitals.TTFB).toEqual({ p75: null, samples: 0, good: 0, improve: 0, poor: 0 })
    expect(vitals.pages.map((p) => [p.path, p.views])).toEqual([
      ['/', 2],
      ['/pricing', 2],
    ])
    expect(vitals.pages[0]?.product).toBe(site)
    const mobile = await webVitals(client, {
      ...scope,
      filters: [{ dimension: 'device', value: 'mobile' }],
    })
    expect(mobile.views).toBe(1)
    expect(mobile.vitals.LCP.p75).toBe(3000)
    expect(await webVitals(client, { ...scope, projectIds: [crypto.randomUUID()] })).toMatchObject({
      views: 0,
      pages: [],
    })
  })

  it('counts goals and filters the page to the visits that reached one', async () => {
    const siteOrg = crypto.randomUUID()
    const site = crypto.randomUUID()
    const day = new Date('2026-11-23T00:00:00Z')
    const at = (minutes: number) => toClickHouseTime(new Date(day.getTime() + minutes * 60_000))
    const row = (event: string, visitor: string, path: string, minutes: number, extra = {}) => ({
      org_id: siteOrg,
      project_id: site,
      source_id: crypto.randomUUID(),
      uuid: crypto.randomUUID(),
      timestamp: at(minutes),
      received_at: at(minutes),
      event,
      distinct_id: '',
      session_id: '',
      properties: '{}',
      visitor_id: visitor,
      path,
      is_bot: 0,
      ...extra,
    })
    await insertEvents(client, [
      row('$pageview', 'a', '/', 1, { referrer_host: 'www.google.com' }),
      row('$pageview', 'a', '/checkout/42/done', 2),
      row('signed_up', 'a', '/checkout/42/done', 2),
      row('$pageview', 'b', '/', 3, { referrer_host: 't.co' }),
      row('$pageview', 'b', '/checkout_done', 4),
      row('$pageview', 'c', '/', 5),
      { ...row('$pageview', 'bot', '/checkout/1/done', 6), is_bot: 1 },
    ])
    const goals = [
      {
        id: crypto.randomUUID(),
        projectId: site,
        kind: 'page' as const,
        match: '/checkout/*/done',
      },
      { id: crypto.randomUUID(), projectId: site, kind: 'event' as const, match: 'signed_up' },
      { id: crypto.randomUUID(), projectId: site, kind: 'page' as const, match: '/checkout_done' },
    ]
    const scope = {
      orgId: siteOrg,
      projectIds: [site],
      from: day,
      to: new Date(day.getTime() + 86_400_000),
      goals,
    }
    const counts = await goalConversions(client, scope, goals)
    expect(goals.map((g) => counts.get(g.id))).toEqual([
      { visitors: 1, completions: 1 },
      { visitors: 1, completions: 1 },
      // `_` is literal: /checkout/1/done does not match, and the bot is left out.
      { visitors: 1, completions: 1 },
    ])
    expect(goalPattern('/a_b%*')).toBe('/a\\_b\\%%')
    const reached = {
      ...scope,
      filters: [{ dimension: 'goal' as const, value: goals[0]?.id ?? '' }],
    }
    expect(await trafficSummary(client, reached)).toMatchObject({ pageviews: 2, visitors: 1 })
    const channels = await trafficBreakdown(client, reached, 'channel')
    expect(channels.map((c) => [c.value, c.visitors])).toEqual([['search', 1]])
    expect(
      await trafficSummary(client, { ...reached, filters: [{ dimension: 'goal', value: 'gone' }] }),
    ).toMatchObject({ pageviews: 0 })
  })

  it('counts traffic for all products, a list or one, without bots', async () => {
    const a = crypto.randomUUID()
    const b = crypto.randomUUID()
    const day = new Date('2026-11-20T00:00:00Z')
    const at = (hours: number) => toClickHouseTime(new Date(day.getTime() + hours * 3_600_000))
    const base = {
      org_id: org,
      source_id: crypto.randomUUID(),
      received_at: at(0),
      distinct_id: '',
      session_id: '',
      properties: '{}',
      event: '$pageview',
      is_bot: 0,
    }
    const view = (project: string, hours: number, extra: Record<string, unknown>) => ({
      ...base,
      project_id: project,
      uuid: crypto.randomUUID(),
      timestamp: at(hours),
      ...extra,
    })
    await insertEvents(client, [
      view(a, 1, { visitor_id: 'v1', path: '/', referrer_host: 'google.com' }),
      view(a, 1, { visitor_id: 'v1', path: '/precos', referrer_host: 'google.com' }),
      view(a, 2, { visitor_id: 'v2', path: '/', utm_source: 'instagram' }),
      view(b, 2, { visitor_id: 'v3', path: '/', distinct_id: 'user-9' }),
      view(b, 3, { visitor_id: 'v4', path: '/', distinct_id: 'user-9' }),
      view(a, 3, { visitor_id: 'bot', path: '/', is_bot: 1 }),
      { ...view(a, 3, { visitor_id: 'v1' }), event: 'signup.completed' },
    ])
    const scope = { orgId: org, from: day, to: new Date(day.getTime() + 86_400_000) }
    expect(await trafficSummary(client, { ...scope, projectIds: null })).toEqual({
      pageviews: 5,
      visitors: 3,
      bots: 1,
    })
    expect(await trafficSummary(client, { ...scope, projectIds: [b] })).toMatchObject({
      pageviews: 2,
      visitors: 1,
    })
    expect(await trafficSummary(client, { ...scope, projectIds: [] })).toMatchObject({
      pageviews: 0,
    })
    const sources = await trafficBreakdown(client, { ...scope, projectIds: [a] }, 'source')
    expect(sources).toEqual([
      // The Google visit saw two pages; the Instagram one bounced.
      { value: 'google.com', pageviews: 2, visitors: 1, bounce: 0 },
      { value: 'instagram', pageviews: 1, visitors: 1, bounce: 1 },
    ])
    const series = await trafficSeries(client, { ...scope, projectIds: null }, 'hour')
    expect(series).toHaveLength(24)
    expect(series[1]).toEqual({ at: new Date('2026-11-20T01:00:00Z'), pageviews: 2, visitors: 1 })
    expect(series[0]?.pageviews).toBe(0)

    // Days start at local midnight: 03:00 UTC in São Paulo.
    const week = { ...scope, projectIds: null, to: new Date(day.getTime() + 2 * 86_400_000) }
    const days = await trafficSeries(client, { ...week, timeZone: 'America/Sao_Paulo' }, 'day')
    expect(days.map((d) => d.at.toISOString())).toEqual([
      '2026-11-19T03:00:00.000Z',
      '2026-11-20T03:00:00.000Z',
      '2026-11-21T03:00:00.000Z',
    ])
    // Hours 1 and 2 UTC are still the 19th there; hour 3 is the 20th.
    expect(days.map((d) => d.pageviews)).toEqual([4, 1, 0])

    const byProduct = await trafficSeriesByProduct(client, { ...scope, projectIds: null }, 'hour')
    expect(byProduct.get(b)?.map((p) => p.pageviews)).toEqual([1, 1])
    const filled = fillSeries(
      byProduct.get(b) ?? [],
      series.map((p) => p.at),
    )
    expect(filled).toHaveLength(24)
    expect(filled.slice(0, 4).map((p) => p.visitors)).toEqual([0, 0, 1, 1])

    const minuteAfter = new Date(day.getTime() + 3 * 3_600_000 + 60_000)
    expect(await onlineNow(client, { orgId: org, projectIds: null }, minuteAfter)).toBe(1)
    expect(await onlineNow(client, { orgId: org, projectIds: [a] }, minuteAfter)).toBe(0)
  })

  it('filters, groups by channel and entry page, and counts returning visitors', async () => {
    const shop = crypto.randomUUID()
    const persistent = crypto.randomUUID()
    const daily = crypto.randomUUID()
    const day = new Date('2026-10-10T00:00:00Z')
    const at = (hours: number) => toClickHouseTime(new Date(day.getTime() + hours * 3_600_000))
    const view = (hours: number, extra: Record<string, unknown>) => ({
      org_id: org,
      project_id: shop,
      source_id: persistent,
      uuid: crypto.randomUUID(),
      received_at: at(0),
      timestamp: at(hours),
      distinct_id: '',
      session_id: '',
      properties: '{"$screen_width":390}',
      event: '$pageview',
      is_bot: 0,
      ...extra,
    })
    await insertEvents(client, [
      // p1 came the day before the period: returning.
      view(-20, { visitor_id: 'p1', path: '/' }),
      view(2, { visitor_id: 'p1', path: '/blog', referrer_host: 'www.google.com' }),
      view(2.5, { visitor_id: 'p1', path: '/pricing' }),
      view(3, { visitor_id: 'p2', path: '/', referrer_host: 'chatgpt.com' }),
      view(4, {
        visitor_id: 'p3',
        path: '/pricing',
        utm_source: 'newsletter',
        utm_medium: 'email',
      }),
      view(5, { visitor_id: 'p4', path: '/', referrer_host: 'l.instagram.com' }),
      view(6, {
        visitor_id: 'd1',
        path: '/',
        source_id: daily,
        properties: '{"$screen_width":1600}',
      }),
    ])
    const scope = {
      orgId: org,
      projectIds: [shop],
      from: day,
      to: new Date(day.getTime() + 86_400_000),
    }
    const channels = await trafficBreakdown(client, scope, 'channel')
    expect(Object.fromEntries(channels.map((c) => [c.value, c.visitors]))).toEqual({
      search: 1,
      ai: 1,
      email: 1,
      social: 1,
      direct: 1,
    })
    expect(
      await trafficSummary(client, {
        ...scope,
        filters: [{ dimension: 'channel', value: 'search' }],
      }),
    ).toMatchObject({ pageviews: 2, visitors: 1 })

    const entries = await trafficBreakdown(client, scope, 'entry')
    expect(entries.map((e) => [e.value, e.visitors])).toEqual([
      ['/', 3],
      ['/blog', 1],
      ['/pricing', 1],
    ])
    // Whoever entered on /blog: all their pages of that day.
    expect(
      await trafficSummary(client, { ...scope, filters: [{ dimension: 'entry', value: '/blog' }] }),
    ).toMatchObject({ pageviews: 2, visitors: 1 })
    expect(await trafficBreakdown(client, scope, 'page', { search: 'PRIC' })).toEqual([
      { value: '/pricing', pageviews: 2, visitors: 2 },
    ])
    expect(await trafficBreakdown(client, scope, 'page', { limit: 1, offset: 1 })).toHaveLength(1)
    const pages = await trafficBreakdown(client, { ...scope, projectIds: null }, 'page', {
      byProduct: true,
      search: '/blog',
    })
    expect(pages[0]).toMatchObject({ value: '/blog', product: shop })
    expect(await trafficDistinct(client, scope, 'page')).toBe(3)
    expect(
      Object.fromEntries(
        (await trafficBreakdown(client, scope, 'screen')).map((r) => [r.value, r.visitors]),
      ),
    ).toEqual({ phone: 4, desktop: 1 })

    // Totals and series in one pass match the two queries they replace.
    const both = await trafficTotalsAndSeries(client, scope, 'hour')
    expect(both.summary).toEqual(await trafficSummary(client, scope))
    expect(both.series).toEqual(await trafficSeries(client, scope, 'hour'))

    // The Traffic page reads every list in two queries: the same rows and
    // counts as one breakdown and one count per dimension, with and without filters.
    const dims = [
      'channel',
      'source',
      'entry',
      'exit',
      'page',
      'screen',
      'country',
      'product',
    ] as const
    for (const filtered of [
      scope,
      { ...scope, filters: [{ dimension: 'channel' as const, value: 'search' }] },
    ]) {
      for (const several of [false, true]) {
        const wide = several ? { ...filtered, projectIds: null } : filtered
        const lists = await trafficLists(
          client,
          wide,
          Object.fromEntries(dims.map((d) => [d, 2])),
          several,
        )
        for (const d of dims) {
          expect(lists[d]?.rows).toEqual(
            await trafficBreakdown(client, wide, d, { limit: 2, byProduct: several }),
          )
          expect(lists[d]?.total).toBe(await trafficDistinct(client, wide, d, several))
        }
      }
    }

    expect(await trafficReturning(client, scope, [persistent])).toEqual({
      visitors: 4,
      returning: 1,
    })
    expect(await trafficReturning(client, scope, [])).toBeNull()

    const nextDay = new Date(day.getTime() + 86_400_000)
    expect(await lastPageview(client, org, persistent, nextDay)).toEqual({
      at: new Date(day.getTime() + 5 * 3_600_000),
      path: '/',
    })
    expect(await lastPageview(client, org, crypto.randomUUID(), nextDay)).toBeNull()

    const activity = await sourceActivity(
      client,
      org,
      shop,
      new Date(day.getTime() + 12 * 3_600_000),
    )
    expect(activity.get(persistent)).toMatchObject({ last: day, events: 0 })
    expect(activity.get(persistent)?.pageviews).toBeGreaterThan(0)
    expect(activity.has(crypto.randomUUID())).toBe(false)
  })

  it('cuts buckets like ClickHouse WITH FILL in any time zone', async () => {
    const cases: { from: string; to: string; tz: string; bucket: 'hour' | 'day' }[] = [
      {
        from: '2026-10-31T12:00:00Z',
        to: '2026-11-02T12:00:00Z',
        tz: 'America/New_York',
        bucket: 'day',
      },
      {
        from: '2026-03-07T10:17:00Z',
        to: '2026-03-09T10:00:00Z',
        tz: 'America/New_York',
        bucket: 'hour',
      },
      {
        from: '2026-11-01T02:30:00Z',
        to: '2026-11-03T00:00:00Z',
        tz: 'America/New_York',
        bucket: 'hour',
      },
      {
        from: '2026-12-01T00:00:00Z',
        to: '2026-12-31T03:00:00Z',
        tz: 'America/Sao_Paulo',
        bucket: 'day',
      },
      {
        from: '2026-12-15T13:45:10Z',
        to: '2026-12-16T13:45:10Z',
        tz: 'America/Sao_Paulo',
        bucket: 'hour',
      },
      {
        from: '2026-12-15T13:45:10Z',
        to: '2026-12-16T13:45:10Z',
        tz: 'Asia/Kolkata',
        bucket: 'hour',
      },
      {
        from: '2026-09-01T00:00:00Z',
        to: '2026-12-01T00:00:00Z',
        tz: 'Asia/Kolkata',
        bucket: 'day',
      },
      {
        from: '2026-03-27T00:00:00Z',
        to: '2026-04-06T00:00:00Z',
        tz: 'Australia/Lord_Howe',
        bucket: 'day',
      },
      {
        from: '2026-04-04T10:00:00Z',
        to: '2026-04-05T20:00:00Z',
        tz: 'Australia/Lord_Howe',
        bucket: 'hour',
      },
      { from: '2026-12-16T00:00:00Z', to: '2026-12-16T00:00:00Z', tz: 'UTC', bucket: 'hour' },
    ]
    for (const c of cases) {
      const { start, step } = bucketSql(c.bucket)
      const first = `${start}(toDateTime({from:DateTime64(3, 'UTC')}, 'UTC'), {tz:String})`
      const result = await client.query({
        query: `SELECT ${first} AS at ORDER BY at
          WITH FILL FROM ${first} TO toDateTime({to:DateTime64(3, 'UTC')}, 'UTC') STEP ${step}`,
        query_params: {
          from: toClickHouseTime(new Date(c.from)),
          to: toClickHouseTime(new Date(c.to)),
          tz: c.tz,
        },
        clickhouse_settings: { date_time_output_format: 'iso' },
        format: 'JSONEachRow',
      })
      const expected = (await result.json<{ at: string }>()).map((r) =>
        new Date(r.at).toISOString(),
      )
      const mine = bucketTimes(
        { from: new Date(c.from), to: new Date(c.to), timeZone: c.tz },
        c.bucket,
      ).map((d) => d.toISOString())
      expect(mine, `${c.tz} ${c.bucket} ${c.from}`).toEqual(c.from === c.to ? [] : expected)
    }
  })

  it('keeps an hour-by-hour uptime history per product', async () => {
    const a = crypto.randomUUID()
    const b = crypto.randomUUID()
    const day = new Date('2026-11-21T00:00:00Z')
    const at = (hours: number) => toClickHouseTime(new Date(day.getTime() + hours * 3_600_000))
    const check = (project: string, hours: number, up: 0 | 1) => ({
      org_id: org,
      project_id: project,
      monitor_id: crypto.randomUUID(),
      timestamp: at(hours),
      up,
      status_code: up ? 200 : 502,
      duration_ms: 100,
      error: up ? '' : 'HTTP 502',
      cert_days: null,
    })
    await insertUptimeChecks(client, [
      check(a, 0.5, 1),
      check(a, 0.6, 0),
      check(a, 5, 1),
      check(b, 1, 1),
    ])
    const scope = { orgId: org, from: day, to: new Date(day.getTime() + 86_400_000) }
    const history = await uptimeHistory(client, { ...scope, projectIds: [a] }, 'hour')
    expect([...history.keys()]).toEqual([a])
    const ofA = history.get(a)
    expect(ofA).toMatchObject({ checks: 3, ups: 2 })
    expect(ofA?.buckets).toHaveLength(24)
    expect(ofA?.buckets[0]).toMatchObject({ checks: 2, downs: 1 })
    expect(ofA?.buckets[1]).toMatchObject({ checks: 0, downs: 0 })
    expect(ofA?.buckets[5]).toMatchObject({ checks: 1, downs: 0 })
    expect(await uptimeHistory(client, { ...scope, projectIds: [] }, 'hour')).toEqual(new Map())
    const byMonitor = await uptimeHistory(client, { ...scope, projectIds: [a] }, 'day', 'monitor')
    expect(byMonitor.size).toBe(3)
    const response = await responseSeries(client, { ...scope, projectIds: [a] }, 'hour')
    expect(response).toHaveLength(24)
    expect(response[0]?.medianMs).toBe(100)
    expect(response[1]?.medianMs).toBeNull()
    expect(await uptimeTotals(client, { ...scope, projectIds: [a] })).toEqual({
      checks: 3,
      ups: 2,
      medianMs: 100,
    })
    expect(await uptimeTotals(client, { ...scope, projectIds: [] })).toEqual({
      checks: 0,
      ups: 0,
      medianMs: null,
    })
  })

  it('reads what the TV tiles show for the last 4 hours', async () => {
    const shop = crypto.randomUUID()
    const now = new Date('2026-11-22T12:02:00Z')
    const ago = (minutes: number) => toClickHouseTime(new Date(now.getTime() - minutes * 60_000))
    const check = (minutes: number, up: 0 | 1, ms: number) => ({
      org_id: org,
      project_id: shop,
      monitor_id: crypto.randomUUID(),
      timestamp: ago(minutes),
      up,
      status_code: up ? 200 : 502,
      duration_ms: ms,
      error: up ? '' : 'HTTP 502',
      cert_days: null,
    })
    await insertUptimeChecks(client, [check(1, 1, 100), check(30, 1, 300), check(200, 0, 900)])
    const event = (minutes: number, event: string, visitor: string, extra = {}) => ({
      org_id: org,
      project_id: shop,
      source_id: crypto.randomUUID(),
      uuid: crypto.randomUUID(),
      received_at: ago(minutes),
      timestamp: ago(minutes),
      distinct_id: '',
      session_id: '',
      properties: '{}',
      event,
      visitor_id: visitor,
      is_bot: 0,
      ...extra,
    })
    await insertEvents(client, [
      event(2, '$pageview', 'v1'),
      event(3, '$pageview', 'v2'),
      event(3, '$pageview', 'bot', { is_bot: 1 }),
      event(60, '$pageview', 'v3'),
      event(10, 'signed_up', 'v1'),
      // Yesterday: not today, outside the 4 hours.
      event(13 * 60, '$pageview', 'v4'),
    ])
    const dayStart = new Date('2026-11-22T00:00:00Z')
    const tv = await tvActivity(client, org, [shop], dayStart, now)
    const tile = tv.get(shop)
    expect(tile).toMatchObject({
      responseMs: 200,
      visitorsNow: 2,
      pageviewsToday: 3,
      eventsToday: 1,
    })
    expect(tile?.checks).toHaveLength(TV_SLOTS)
    expect(tile?.checks?.at(-1)).toBe('up')
    expect(tile?.checks?.filter((c) => c === 'down')).toHaveLength(1)
    expect(tile?.spark.reduce((a, b) => a + b, 0)).toBe(3)
    expect(await tvActivity(client, org, [], dayStart, now)).toEqual(new Map())
  })

  it('reads how a service sends around this time of day, across logs, spans and metrics', async () => {
    const project = crypto.randomUUID()
    const source = '00000000-0000-4000-8000-0000000000c3'
    const at = new Date(Date.UTC(2026, 10, 28, 12, 0, 0))
    // A day back, hours and minutes from `at`, as ClickHouse's nanosecond text.
    const back = (days: number, minutes: number) =>
      `${toClickHouseTime(new Date(at.getTime() - days * 86_400_000 + minutes * 60_000))}000000`
    const log = (timestamp: string, service: string) => ({
      org_id: org,
      project_id: project,
      source_id: source,
      timestamp,
      observed_at: timestamp,
      severity_number: 9,
      level: 'info',
      service,
      body: 'tick',
      trace_id: '',
      span_id: '',
      scope: '',
      attributes: {},
      resource: {},
      masked: 0,
      retention_days: 3650,
    })
    await insertLogs(client, [
      // Two lines in one minute, a day back: one minute.
      log(back(1, 5), 'worker'),
      log(back(1, 5), 'worker'),
      // Two hours off the time it compares: outside the window, not counted.
      log(back(1, 120), 'worker'),
      // Today, inside the window: not history, not counted.
      log(back(0, -10), 'worker'),
      // A cron that logs every 5 minutes, every day: never quiet for longer.
      ...Array.from({ length: 7 }, (_, day) =>
        Array.from({ length: 36 }, (_, i) => log(back(day + 1, -90 + i * 5), 'cron')),
      ).flat(),
    ])
    await insertMetrics(client, [
      {
        org_id: org,
        project_id: project,
        source_id: source,
        // The same minute as the log lines: still one minute.
        timestamp: back(1, 5),
        start_timestamp: back(1, 4),
        name: 'queue.depth',
        description: '',
        unit: '',
        type: 'gauge',
        temporality: '',
        is_monotonic: 0,
        service: 'worker',
        scope: '',
        attributes: {},
        resource: {},
        value: 3,
        count: 0,
        sum: null,
        min: null,
        max: null,
        bucket_counts: [],
        explicit_bounds: [],
        extra: '',
        flags: 0,
        masked: 0,
        retention_days: 3650,
      },
    ])
    await insertSpans(client, [
      {
        org_id: org,
        project_id: project,
        source_id: source,
        timestamp: back(3, -20),
        duration_ns: 1_000_000,
        trace_id: 'c'.repeat(32),
        span_id: 'd'.repeat(16),
        parent_span_id: '',
        trace_state: '',
        name: 'job',
        kind: 'internal',
        service: 'worker',
        scope: '',
        scope_version: '',
        status_code: 'ok',
        status_message: '',
        attributes: {},
        resource: {},
        events: '[]',
        links: '[]',
        dropped: 0,
        masked: 0,
        retention_days: 3650,
      },
    ])
    const normals = await serviceNormals(
      client,
      [
        { orgId: org, projectId: project, service: 'worker' },
        { orgId: org, projectId: project, service: 'cron' },
        { orgId: org, projectId: project, service: 'idle' },
      ],
      at,
    )
    // worker: a day back it sent in minute 95 of the 180 (a log and a metric
    // point in one minute), 3 days back in minute 70 (a span): its longest
    // quiet counts from the window's start and to its end.
    expect(normals.map((n) => [n.service, n.daysSeen, n.longestQuiet])).toEqual([
      ['worker', 2, 110],
      ['cron', 7, 5],
      ['idle', 0, 180],
    ])
    expect(await serviceNormals(client, [], at)).toEqual([])
    // The services the product sent from, newest first.
    const listed = await productServices(
      client,
      org,
      project,
      new Date(at.getTime() - 8 * 86_400_000),
    )
    expect(listed.map((s) => s.service)[0]).toBe('worker')
  })
  it('reads the latest CPU and memory of each container', async () => {
    const now = Date.now()
    const point = (name: string, container: string, minutesAgo: number, value: number) => ({
      org_id: org,
      project_id: '00000000-0000-4000-8000-0000000000d1',
      source_id: '00000000-0000-4000-8000-0000000000d2',
      timestamp: toClickHouseTime(new Date(now - minutesAgo * 60_000)),
      start_timestamp: toClickHouseTime(new Date(now - minutesAgo * 60_000)),
      name,
      description: '',
      unit: name.endsWith('utilization') ? '1' : 'By',
      type: name.endsWith('utilization') ? 'gauge' : 'sum',
      temporality: name.endsWith('utilization') ? '' : 'cumulative',
      is_monotonic: 0,
      service: 'otelcol-contrib',
      scope: '',
      attributes: {},
      resource: { 'container.name': container },
      value,
      count: 0,
      sum: null,
      min: null,
      max: null,
      bucket_counts: [],
      explicit_bounds: [],
      extra: '',
      flags: 0,
      masked: 0,
      retention_days: 3650,
    })
    await insertMetrics(client, [
      point('container.cpu.utilization', 'web-qwer1234tyui5678', 3, 10),
      point('container.cpu.utilization', 'web-qwer1234tyui5678', 1, 42.5),
      point('container.memory.usage.total', 'web-qwer1234tyui5678', 1, 268_435_456),
      point('container.memory.usage.limit', 'web-qwer1234tyui5678', 1, 1_073_741_824),
      // Too old: not running any more as far as Octadash knows.
      point('container.cpu.utilization', 'old-qwer1234tyui5678', 60, 99),
    ])
    const usage = await containerUsage(client, org)
    expect(usage.has('old-qwer1234tyui5678')).toBe(false)
    expect(usageOf(usage, 'qwer1234tyui5678')).toMatchObject({
      cpu: 42.5,
      memoryBytes: 268_435_456,
      memoryLimitBytes: 1_073_741_824,
      containers: 1,
    })
  })
  it('reads each server and draws the line of its disk', async () => {
    const now = Date.now()
    const project = '00000000-0000-4000-8000-0000000000f1'
    const point = (
      name: string,
      minutesAgo: number,
      value: number,
      attributes: Record<string, string> = {},
      host = 'it-server-1',
    ) => ({
      org_id: org,
      project_id: project,
      source_id: '00000000-0000-4000-8000-0000000000f2',
      timestamp: toClickHouseTime(new Date(now - minutesAgo * 60_000)),
      start_timestamp: toClickHouseTime(new Date(now - minutesAgo * 60_000)),
      name,
      description: '',
      unit: '1',
      type: name === 'system.network.io' ? 'sum' : 'gauge',
      temporality: name === 'system.network.io' ? 'cumulative' : '',
      is_monotonic: name === 'system.network.io' ? 1 : 0,
      service: 'otelcol-contrib',
      scope: '',
      attributes,
      resource: { 'host.name': host },
      value,
      count: 0,
      sum: null,
      min: null,
      max: null,
      bucket_counts: [],
      explicit_bounds: [],
      extra: '',
      flags: 0,
      masked: 0,
      retention_days: 3650,
    })
    const disk = { mountpoint: '/', device: '/dev/vda1' }
    await insertMetrics(client, [
      point('system.cpu.utilization', 1, 0.75, { cpu: 'cpu0', state: 'idle' }),
      point('system.memory.utilization', 1, 0.5, { state: 'used' }),
      point('system.network.io', 6, 1000, { device: 'eth0', direction: 'receive' }),
      point('system.network.io', 1, 31_000, { device: 'eth0', direction: 'receive' }),
      // Twelve hours of a disk going from 60% to 82%, two points an hour.
      ...Array.from({ length: 24 }, (_, i) =>
        point('system.filesystem.utilization', (23 - i) * 30 + 1, 0.6 + (0.22 * i) / 23, disk),
      ),
    ])
    const [server] = (await serverUsage(client, org, [project])).filter(
      (s) => s.host === 'it-server-1',
    )
    expect(server).toMatchObject({ projectId: project, memory: 50, networkIn: 100 })
    expect(server?.cpu).toBeCloseTo(25)
    expect(server?.disks[0]?.percent).toBeCloseTo(82)
    expect(await serverUsage(client, org, [])).toEqual([])

    const trend = (await diskTrends(client, new Date(now + 60_000))).find(
      (t) => t.orgId === org && t.host === 'it-server-1',
    )
    expect(trend).toMatchObject({ projectId: project, mountpoint: '/' })
    expect(trend?.perHour).toBeGreaterThan(0.015)
    const left = hoursUntilFull(trend as NonNullable<typeof trend>)
    expect(left).toBeGreaterThan(5)
    expect(left).toBeLessThan(15)
    const mine = await diskTrends(client, new Date(now + 60_000), undefined, org)
    expect(mine.every((t) => t.orgId === org)).toBe(true)
    expect(mine.some((t) => t.host === 'it-server-1')).toBe(true)
  })
  it('reads each Postgres database and its slowest queries', async () => {
    const now = Date.now()
    const project = '00000000-0000-4000-8000-0000000000d1'
    const source = '00000000-0000-4000-8000-0000000000d2'
    const at = (minutesAgo: number) => toClickHouseTime(new Date(now - minutesAgo * 60_000))
    const resource = (database?: string) => ({
      'host.name': 'a1b2c3',
      'postgresql.server': 'db.internal:5432',
      ...(database ? { 'postgresql.database.name': database } : {}),
    })
    const point = (name: string, minutesAgo: number, value: number, database?: string) => ({
      org_id: org,
      project_id: project,
      source_id: source,
      timestamp: at(minutesAgo),
      start_timestamp: at(minutesAgo),
      name,
      description: '',
      unit: '',
      type: 'sum',
      temporality: 'cumulative',
      is_monotonic: 0,
      service: 'otelcol-contrib',
      scope: '',
      attributes: {},
      resource: resource(database),
      value,
      count: 0,
      sum: null,
      min: null,
      max: null,
      bucket_counts: [],
      explicit_bounds: [],
      extra: '',
      flags: 0,
      masked: 0,
      retention_days: 3650,
    })
    await insertMetrics(client, [
      point('postgresql.db_size', 600, 1_000_000, 'shop'),
      point('postgresql.db_size', 2, 1_500_000, 'shop'),
      point('postgresql.backends', 2, 12, 'shop'),
      point('postgresql.connection.max', 2, 100),
      // A database that went quiet hours ago is not shown.
      point('postgresql.db_size', 300, 10, 'old'),
    ])
    const top = (minutesAgo: number, id: string, text: string, calls: number, ms: number) => ({
      org_id: org,
      project_id: project,
      source_id: source,
      timestamp: `${at(minutesAgo)}000000`,
      observed_at: `${at(minutesAgo)}000000`,
      severity_number: 9,
      level: 'info',
      service: 'otelcol-contrib',
      body: '',
      trace_id: '',
      span_id: '',
      scope: '',
      attributes: {
        'event.name': 'db.server.top_query',
        'db.namespace': 'shop',
        'db.query.text': text,
        'postgresql.queryid': id,
        'postgresql.calls': String(calls),
        'postgresql.total_exec_time': String(ms),
      },
      resource: resource(),
      masked: 0,
      retention_days: 3650,
    })
    await insertLogs(client, [
      top(30, '1', 'SELECT * FROM orders WHERE customer_id = $1', 10, 4000),
      top(20, '1', 'SELECT * FROM orders WHERE customer_id = $1', 10, 6000),
      top(10, '2', 'UPDATE carts SET total = $1', 100, 500),
      // Older than the day asked for.
      top(60 * 30, '3', 'DELETE FROM sessions', 1, 99_999),
    ])
    const dbs = await databaseUsage(client, org, [project])
    expect(dbs).toEqual([
      expect.objectContaining({
        server: 'db.internal:5432',
        database: 'shop',
        sizeBytes: 1_500_000,
        growthBytesDay: 500_000,
        connections: 12,
        maxConnections: 100,
      }),
    ])
    const slow = await slowQueries(client, org, [project])
    expect(slow.map((q) => [q.query, q.calls, q.totalMs, q.meanMs])).toEqual([
      ['SELECT * FROM orders WHERE customer_id = $1', 20, 10_000, 500],
      ['UPDATE carts SET total = $1', 100, 500, 5],
    ])
  })
  it('counts crash-free sessions of the app by version', async () => {
    const project = '00000000-0000-4000-8000-0000000000e1'
    const source = '00000000-0000-4000-8000-0000000000e2'
    const at = new Date(Date.now() - 30 * 60_000)
    const time = toClickHouseTime(at)
    const event = (session: string, version: string, lib = 'octadash-react-native') => ({
      org_id: org,
      project_id: project,
      source_id: source,
      uuid: crypto.randomUUID(),
      timestamp: time,
      received_at: time,
      event: '$screen',
      distinct_id: '',
      session_id: session,
      properties: JSON.stringify({ $lib: lib, $app_version: version }),
    })
    await insertEvents(client, [
      event('s1', '2.0.0'),
      event('s1', '2.0.0'),
      event('s2', '2.0.0'),
      event('s3', '1.9.0'),
      // A site's session: not an app session.
      event('w1', '', 'web'),
    ])
    const error = (session: string, level: string, handled: number) => ({
      org_id: org,
      project_id: project,
      source_id: source,
      issue_id: '00000000-0000-4000-8000-0000000000e3',
      event_id: crypto.randomUUID().replaceAll('-', ''),
      fingerprint: 'f',
      timestamp: time,
      received_at: time,
      type: 'TypeError',
      value: 'boom',
      level,
      handled,
      platform: 'javascript',
      sdk: 'octadash.react-native',
      release: 'app@2.0.0',
      environment: 'production',
      culprit: '',
      url: '',
      path: '',
      browser: '',
      os: 'iOS',
      country: '',
      person: '',
      exception: '[]',
      breadcrumbs: '[]',
      tags: '{}',
      trace_id: '',
      event: JSON.stringify({ extra: { session_id: session } }),
    })
    // s1 crashed (twice); s2 had a handled error only.
    await insertErrors(client, [
      error('s1', 'fatal', 0),
      error('s1', 'fatal', 0),
      error('s2', 'error', 1),
    ])
    const result = await crashFreeSessions(client, {
      orgId: org,
      projectIds: [project],
      from: new Date(at.getTime() - 60_000),
      to: new Date(),
    })
    expect(result).toEqual({
      sessions: 3,
      crashed: 1,
      versions: [
        { version: '2.0.0', sessions: 2, crashed: 1 },
        { version: '1.9.0', sessions: 1, crashed: 0 },
      ],
    })
    expect(crashFreeRate(result)).toBeCloseTo(2 / 3)
  })
})
