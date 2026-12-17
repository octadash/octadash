/**
 * Fills an EMPTY Octadash with a large, made-up history: 10 products, 90 days,
 * millions of events (clicks and survey answers among them), errors, logs, spans,
 * metrics (servers among them), AI calls, uptime checks, payments, subscriptions,
 * e-mails, deploys, goals and a year or two of history imported from another tool.
 * The numbers come from hashes of the row number, so the same scale always
 * gives the same data, and the budgets in budgets.json stay comparable.
 *
 * Run `pnpm db:migrate` first, then:
 *
 *   DATABASE_URL=... CLICKHOUSE_URL=... OCTADASH_SECRET=... OCTADASH_URL=http://localhost:3000 \
 *     pnpm --filter @octadash/perf seed [--scale ci|full]
 *
 * It refuses to run on an install that already has a person in it: it is for
 * a database made for the test, never one people rely on.
 */

import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { buildAuthOptions, needsSetup } from '@octadash/auth'
import {
  createClickHouse,
  createConnection,
  createDb,
  createMonitor,
  createProject,
  createSource,
  setConnectionProject,
  setProjectArea,
} from '@octadash/db'
import { betterAuth } from 'better-auth'
import { SCALES, type Scale, SEED, zipfSlots } from './scale'

const { values: opts } = parseArgs({
  options: { scale: { type: 'string', default: 'ci' } },
})
if (!(opts.scale in SCALES)) {
  console.error(`Unknown --scale ${opts.scale}: use ${Object.keys(SCALES).join(' or ')}.`)
  process.exit(2)
}
const scale: Scale = SCALES[opts.scale as keyof typeof SCALES]

const env = (name: string) => {
  const value = process.env[name]
  if (!value) {
    console.error(`Missing ${name}.`)
    process.exit(2)
  }
  return value
}

const { db, pool } = createDb(env('DATABASE_URL'), { applicationName: 'octadash-perf' })
const clickhouse = createClickHouse(env('CLICKHOUSE_URL'), { applicationName: 'octadash-perf' })

/** Product names made up for the test: never a real product. */
const NAMES = [
  'Lumen Notes',
  'Pebble Pay',
  'Orbit Forms',
  'Maple Books',
  'Tidal Chat',
  'Quill Docs',
  'Ember Shop',
  'Atlas Maps',
  'Fern Health',
  'Nimbus Drive',
]

const started = Date.now()
const step = (what: string) =>
  console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${what}`)

async function run(query: string, params: Record<string, unknown> = {}) {
  await clickhouse.command({
    query,
    query_params: params,
    clickhouse_settings: { max_insert_threads: '4', max_threads: 4 },
  })
}

async function main() {
  if (!(await needsSetup(pool))) {
    console.error('This install already has people in it. The seed only fills an empty one.')
    process.exit(2)
  }

  const auth = betterAuth(
    buildAuthOptions({
      pool,
      secret: env('OCTADASH_SECRET'),
      baseURL: env('OCTADASH_URL'),
    }),
  )
  const { user } = await auth.api.signUpEmail({
    body: { name: 'Perf Owner', email: SEED.email, password: SEED.password },
  })
  const org = await auth.api.createOrganization({
    body: { name: 'Perf Lab', slug: 'perf-lab', userId: user.id },
  })
  if (!org) throw new Error('Could not create the organization.')
  step(`owner ${SEED.email} and organization`)

  const products: {
    id: string
    slug: string
    source: string
    monitors: string[]
    issues: string[]
    survey: string
    sender: string
  }[] = []
  for (const name of NAMES.slice(0, scale.products)) {
    const project = await createProject(db, org.id, { name })
    const source = await createSource(db, org.id, project.id, {
      name: 'Web',
      platform: 'nextjs',
      areas: ['traffic', 'usage', 'errors', 'logs'],
    })
    if (!source) throw new Error('Could not create a source.')
    for (const area of [
      'uptime',
      'traffic',
      'usage',
      'errors',
      'costs',
      'logs',
      'money',
    ] as const) {
      await setProjectArea(db, org.id, project.id, area, 'set_up')
    }
    const monitors: string[] = []
    for (const [i, path] of ['/', '/health', '/api/status'].entries()) {
      const monitor = await createMonitor(db, org.id, project.id, {
        name: i === 0 ? 'Site' : path,
        kind: i === 1 ? 'health' : 'site',
        url: `https://${project.slug}.example.com${path}`,
        intervalSeconds: 60,
        graceSeconds: 0,
      })
      if (!monitor) throw new Error('Could not create a monitor.')
      monitors.push(monitor.id)
    }
    products.push({
      id: project.id,
      slug: project.slug,
      source: source.id,
      monitors,
      issues: [],
      survey: randomUUID(),
      sender: `no-reply@${project.slug}.example.com`,
    })
  }
  step(`${products.length} products, sources and monitors`)

  // Error groups live in Postgres; the occurrences in ClickHouse point at them.
  for (const [p, product] of products.entries()) {
    const rows = await pool.query<{ id: string }>(
      `insert into error_issue (id, org_id, project_id, fingerprint, type, value, culprit, platform,
         level, handled, first_seen, last_seen, first_release, last_release, times_seen, status)
       select gen_random_uuid(), $1::uuid, $2::uuid, 'perf-' || $3::text || '-' || n,
         (array['TypeError','RangeError','Error','DatabaseError','TimeoutError'])[1 + n % 5],
         'Cannot read properties of undefined (reading ''item' || n || ''')',
         'app/routes/page' || (n % 40) || '.tsx', 'javascript',
         case when n % 7 = 0 then 'warning' else 'error' end, n % 3 = 0,
         now() - make_interval(days => $5::int) + make_interval(mins => n),
         now() - make_interval(mins => n * 7),
         'v1.0.' || (n % 10), 'v1.4.' || (n % 10), 0,
         case when n % 5 = 0 then 'resolved' else 'unresolved' end
       from generate_series(1, $4::int) n
       returning id`,
      [org.id, product.id, p, scale.issuesPerProduct, scale.days],
    )
    product.issues = rows.rows.map((row) => row.id)
    await pool.query(
      `insert into incident (id, org_id, project_id, monitor_id, kind, level, dedupe_key, data,
         started_at, notify_after, resolved_at, acknowledged_at, acknowledged_by)
       select gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'monitor_down', 'emergency',
         'perf-' || $2::text || '-' || n,
         jsonb_build_object('name', 'Site', 'url', 'https://example.com/', 'reason', 'timeout'),
         t, t, t + make_interval(mins => 3 + n % 40), t + make_interval(mins => 1 + n % 5), $6
       from generate_series(1, $4::int) n,
         lateral (select now() - make_interval(hours => n * 24 * $5::int / $4::int) as t) s`,
      [org.id, product.id, product.monitors[0], scale.incidentsPerProduct, scale.days, user.id],
    )
  }
  step('error groups and past emergencies in Postgres')

  // What the newer screens read from Postgres: goals, a survey, deploys, the
  // payment and e-mail accounts with their products, and an import that covers
  // the days before the seed's own.
  const money = randomUUID()
  await createConnection(db, org.id, money, {
    integration: 'stripe',
    name: 'Stripe',
    secrets: '{}',
    keyHint: 'perf',
    webhookToken: randomUUID(),
  })
  const mail = randomUUID()
  await createConnection(db, org.id, mail, {
    integration: 'resend',
    name: 'Resend',
    secrets: '{}',
    keyHint: 'perf',
    webhookToken: randomUUID(),
  })
  const day = (daysAgo: number) =>
    new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)
  for (const product of products) {
    await setConnectionProject(db, org.id, money, product.id, { mode: 'all' })
    await pool.query(
      `insert into email_sender (connection_id, sender, org_id, project_id, name)
       values ($1, $2, $3, $4, $2)`,
      [mail, product.sender, org.id, product.id],
    )
    await pool.query(
      `insert into traffic_goal (id, org_id, project_id, name, kind, match)
       values (gen_random_uuid(), $1, $2, 'Pricing', 'page', '/pricing'),
              (gen_random_uuid(), $1, $2, 'Sign up', 'event', 'signed_up')`,
      [org.id, product.id],
    )
    await pool.query(
      `insert into survey (id, org_id, project_id, kind, question, created_by)
       values ($1, $2, $3, 'nps', 'How likely are you to recommend us?', $4)`,
      [product.survey, org.id, product.id, user.id],
    )
    await pool.query(
      `insert into deploy (id, org_id, project_id, source, key, environment, status, version,
         commit, started_at, finished_at, data)
       select gen_random_uuid(), $1::uuid, $2::uuid, 'api', 'perf-' || $2::text || '-' || n,
         'production', case when n % 15 = 0 then 'failed' else 'finished' end, 'v1.' || n,
         md5(n::text), t, t + interval '4 minutes', '{}'::jsonb
       from generate_series(1, $3::int) n,
         lateral (select now() - make_interval(secs => n * 86400.0 / $4::int) as t) s`,
      [org.id, product.id, scale.days * scale.deploysPerDay, scale.deploysPerDay],
    )
    await pool.query(
      `insert into traffic_import (id, org_id, project_id, tool, file_name, first_day, last_day,
         pageviews, visitors, created_by)
       values ($1, $2, $3, 'plausible', 'perf.zip', $4, $5, 0, 0, $6)`,
      [
        randomUUID(),
        org.id,
        product.id,
        day(scale.days + scale.importedDays),
        day(scale.days + 1),
        user.id,
      ],
    )
  }
  step('goals, surveys, deploys, payment and e-mail accounts, imports')

  const params = {
    org: org.id,
    projects: products.map((p) => p.id),
    sources: products.map((p) => p.source),
    monitors: products.flatMap((p) => p.monitors),
    surveys: products.map((p) => p.survey),
    senders: products.map((p) => p.sender),
    money,
    mail,
    // Product i gets a share of 1/(i+1): one big product, a long tail.
    pick: zipfSlots(products.length),
    seconds: scale.days * 86_400,
  }
  // p: the product's place in the arrays; ts: a moment in the last `days`, busier by day.
  const P = `{pick:Array(UInt8)}[1 + cityHash64(number, 1) % 100]`
  const TS = `now64(3) - toIntervalMillisecond(cityHash64(number, 2) % ({seconds:UInt32} * 1000))`

  await chunks('events', scale.events, async (offset, size) => {
    await run(
      `INSERT INTO events (org_id, project_id, source_id, uuid, timestamp, received_at, event,
         distinct_id, session_id, properties, visitor_id, path, host, referrer_host, utm_source,
         utm_medium, utm_campaign, browser, os, device, country, is_bot)
       SELECT {org:UUID}, {projects:Array(UUID)}[p], {sources:Array(UUID)}[p], generateUUIDv4(number), ts, ts,
         e,
         if(h % 3 = 0, concat('user-', toString(cityHash64(number, 4) % 50000)), ''),
         concat('s-', toString(toDate(ts)), '-', toString(cityHash64(number, 5) % 60000)),
         multiIf(
           e IN ('$autocapture', '$rageclick', '$dead_click'),
           concat('{"$lib":"web","$event_type":"click","$selector":"main > button.action-',
             toString(c % 12), '","$el_text":"', ['Buy now', 'Sign up', 'Pricing', 'Open', 'Save',
             'Share'][1 + c % 6], '"}'),
           startsWith(e, 'survey '),
           concat('{"$lib":"web","$survey_id":"', toString({surveys:Array(String)}[p]),
             '","$survey_response":', toString(c % 11), '}'),
           '{"$lib":"web"}'),
         -- About three page views per visit, and a third of visitors coming back on other days.
         if(cityHash64(number, 6) % 3 = 0, concat('r-', toString(cityHash64(number, 20) % 40000)),
           concat('v-', toString(toDate(ts)), '-', toString(cityHash64(number, 21) % 40000))),
         ['/', '/pricing', '/docs', '/blog', '/sign-up', '/app', '/app/settings', '/app/editor',
           '/features', '/about'][1 + cityHash64(number, 7) % 10],
         'app.example.com',
         ['', '', 'google.com', 'news.ycombinator.com', 't.co', 'chatgpt.com'][1 + h % 6],
         ['', '', '', 'newsletter', 'google'][1 + cityHash64(number, 8) % 5], '', '',
         ['Chrome', 'Safari', 'Firefox', 'Edge'][1 + h % 4],
         ['Mac OS X', 'Windows', 'iOS', 'Android', 'Linux'][1 + cityHash64(number, 9) % 5],
         ['desktop', 'mobile', 'tablet'][1 + h % 3],
         ['BR', 'US', 'PT', 'DE', 'IN', 'AR'][1 + cityHash64(number, 10) % 6],
         toUInt8(h % 50 = 0)
       FROM (SELECT number, ${P} AS p, ${TS} AS ts, cityHash64(number, 3) AS h,
               cityHash64(number, 22) AS c,
               -- Most are page views; one in 20 a click (some rage or dead), a few survey answers.
               multiIf(h % 20 < 13, '$pageview',
                 h % 20 = 13, ['$autocapture', '$autocapture', '$autocapture', '$rageclick',
                   '$dead_click'][1 + c % 5],
                 h % 20 = 14 AND c % 10 = 0, ['survey shown', 'survey sent', 'survey dismissed'][1 + c % 3],
                 ['signed_up', 'clicked_buy', 'opened_editor', 'shared_doc', 'invited_member',
                   'exported_pdf'][1 + h % 6]) AS e
             FROM numbers(${offset}, ${size}))`,
      params,
    )
  })

  // The error groups' ids are too many for a query parameter: a scratch table holds them.
  await run(`CREATE TABLE IF NOT EXISTS perf_issue (p UInt8, n UInt32, id UUID) ENGINE = Memory`)
  await clickhouse.insert({
    table: 'perf_issue',
    values: products.flatMap((product, p) => product.issues.map((id, n) => ({ p: p + 1, n, id }))),
    format: 'JSONEachRow',
  })
  await chunks('errors', scale.errors, async (offset, size) => {
    await run(
      `INSERT INTO errors (org_id, project_id, source_id, issue_id, event_id, fingerprint, timestamp,
         received_at, type, value, level, handled, platform, sdk, release, environment, culprit, url,
         path, browser, os, country, person, exception, breadcrumbs, tags, trace_id)
       SELECT {org:UUID}, {projects:Array(UUID)}[r.p], {sources:Array(UUID)}[r.p], i.id,
         lower(hex(generateUUIDv4(number))), '',
         ts, ts, 'TypeError', 'Cannot read properties of undefined', 'error', 0, 'javascript',
         'sentry.javascript.browser', concat('v1.4.', toString(h % 10)), 'production',
         'app/routes/page.tsx', 'https://app.example.com/app', '/app', 'Chrome', 'Windows', 'BR',
         if(h % 4 = 0, concat('user-', toString(h % 50000)), ''),
         '[]', '[]', '{}', lower(hex(cityHash64(number, 11)))
       FROM (SELECT number, ${P} AS p, ${TS} AS ts, cityHash64(number, 3) AS h,
               -- A few groups take most occurrences, as in real apps.
               toUInt32(h % (1 + cityHash64(number, 12) % {perProduct:UInt32})) AS n
             FROM numbers(${offset}, ${size})) AS r
       INNER JOIN perf_issue AS i ON i.p = r.p AND i.n = r.n`,
      { ...params, perProduct: scale.issuesPerProduct },
    )
  })
  await run('DROP TABLE perf_issue')

  await chunks('logs', scale.logs, async (offset, size) => {
    await run(
      `INSERT INTO logs (org_id, project_id, source_id, timestamp, observed_at, severity_number,
         level, service, body, trace_id, span_id, scope, attributes, resource, masked, retention_days)
       SELECT {org:UUID}, {projects:Array(UUID)}[p], {sources:Array(UUID)}[p], ts, ts,
         [9, 9, 9, 9, 13, 17, 5][1 + h % 7] AS sev,
         multiIf(sev >= 17, 'error', sev >= 13, 'warn', sev >= 9, 'info', 'debug'),
         ['api', 'worker', 'web'][1 + cityHash64(number, 13) % 3],
         concat(['request finished', 'job done', 'cache miss for key', 'payment webhook received',
           'user signed in', 'slow query took', 'retrying request to'][1 + h % 7], ' ',
           toString(cityHash64(number, 14) % 100000)),
         lower(hex(MD5(toString(intDiv(number, 5))))), substring(lower(hex(MD5(toString(number)))), 1, 16), 'app',
         map('http.route', ['/api/items', '/api/users', '/api/pay'][1 + h % 3],
             'http.status_code', toString([200, 200, 200, 404, 500][1 + h % 5])),
         map('service.name', 'api'), 0, 30
       FROM (SELECT number, ${P} AS p, now64(9) - toIntervalMillisecond(cityHash64(number, 2) %
               (least({seconds:UInt32}, 30 * 86400) * 1000)) AS ts, cityHash64(number, 3) AS h
             FROM numbers(${offset}, ${size}))`,
      params,
    )
  })

  await chunks('spans', scale.spans, async (offset, size) => {
    await run(
      `INSERT INTO spans (org_id, project_id, source_id, timestamp, duration_ns, trace_id, span_id,
         parent_span_id, trace_state, name, kind, service, scope, scope_version, status_code,
         status_message, attributes, resource, events, links, dropped, masked, retention_days)
       SELECT {org:UUID}, {projects:Array(UUID)}[p], {sources:Array(UUID)}[p], ts,
         toUInt64(1000000 * (5 + (cityHash64(number, 17) % 1000) * (cityHash64(number, 18) % 3 + 1))),
         lower(hex(MD5(toString(intDiv(number, 5))))), substring(lower(hex(MD5(toString(number)))), 1, 16),
         if(number % 5 = 0, '', substring(lower(hex(MD5(toString(number - 1)))), 1, 16)), '',
         if(number % 5 = 0, ['GET /api/items', 'POST /api/pay', 'GET /api/users', 'GET /app'][1 + h % 4],
           ['db.query', 'http.client', 'cache.get'][1 + h % 3]),
         if(number % 5 = 0, 'server', 'internal'), ['api', 'worker', 'web'][1 + h % 3], 'app', '1.0',
         if(h % 40 = 0, 'error', 'unset'), '', map('http.route', '/api/items'),
         map('service.name', 'api'), '[]', '[]', 0, 0, 30
       FROM (SELECT number, {pick:Array(UInt8)}[1 + cityHash64(intDiv(number, 5), 1) % 100] AS p,
               now64(9) - toIntervalMillisecond(cityHash64(intDiv(number, 5), 2) %
                 (least({seconds:UInt32}, 30 * 86400) * 1000)) AS ts, cityHash64(number, 3) AS h
             FROM numbers(${offset}, ${size}))`,
      params,
    )
  })

  await chunks('metrics', scale.metrics, async (offset, size) => {
    await run(
      `INSERT INTO metrics (org_id, project_id, source_id, timestamp, start_timestamp, name,
         description, unit, type, temporality, is_monotonic, service, scope, attributes, resource,
         value, count, sum, min, max, bucket_counts, explicit_bounds, extra, flags, masked,
         retention_days)
       SELECT {org:UUID}, {projects:Array(UUID)}[p], {sources:Array(UUID)}[p], ts, ts,
         ['process.memory.usage', 'http.server.active_requests', 'queue.depth',
           'system.cpu.utilization', 'system.memory.utilization', 'system.filesystem.utilization'][1 + h % 6] AS name,
         '', 'By', 'gauge', '', 0, 'api', 'app',
         if(startsWith(name, 'system.filesystem'), map('mountpoint', '/', 'device', '/dev/sda1'),
           map('host', concat('node-', toString(h % 4)))),
         map('service.name', 'api', 'host.name', concat('node-', toString(p), '-', toString(h % 4))),
         if(startsWith(name, 'system.'), (cityHash64(number, 19) % 1000) / 1000,
           toFloat64(cityHash64(number, 19) % 1000000)), 0,
         NULL, NULL, NULL, [], [], '', 0, 0, 30
       FROM (SELECT number, ${P} AS p, now64(9) - toIntervalMillisecond(cityHash64(number, 2) %
               (least({seconds:UInt32}, 30 * 86400) * 1000)) AS ts, cityHash64(number, 3) AS h
             FROM numbers(${offset}, ${size}))`,
      params,
    )
  })

  await chunks('ai_calls', scale.aiCalls, async (offset, size) => {
    await run(
      `INSERT INTO ai_calls (org_id, project_id, source_id, timestamp, origin, provider, model,
         operation, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micros,
         priced, duration_ms, is_error, trace_id, span_id, customer, generation_id)
       SELECT {org:UUID}, {projects:Array(UUID)}[p], {sources:Array(UUID)}[p], ts, 'app', 'openrouter',
         ['anthropic/claude-sonnet', 'openai/gpt-mini', 'google/gemini-flash'][1 + h % 3], 'chat',
         500 + h % 4000, 100 + h % 900, 0, 0, 30 + h % 9000, 'reported', 300 + h % 5000,
         toUInt8(h % 60 = 0), '', '', concat('user-', toString(h % 5000)), ''
       FROM (SELECT number, ${P} AS p, ${TS} AS ts, cityHash64(number, 3) AS h
             FROM numbers(${offset}, ${size}))`,
      params,
    )
  })

  // Payments and subscriptions of the Stripe account, every product's share.
  await chunks('payments', scale.payments, async (offset, size) => {
    await run(
      `INSERT INTO payments (org_id, project_id, connection_id, gateway, id, status, amount, refunded,
         fee, currency, method, customer, subscription_id, at, failure, updated_at, dispute, tax,
         plan, country)
       SELECT {org:UUID}, {projects:Array(UUID)}[p], {money:UUID}, 'stripe', concat('py_', toString(number)),
         ['paid', 'paid', 'paid', 'paid', 'paid', 'paid', 'paid', 'paid', 'failed', 'refunded'][1 + h % 10],
         [900, 1900, 4900, 9900][1 + h % 4], if(h % 10 = 9, [900, 1900, 4900, 9900][1 + h % 4], 0),
         toInt64(30 + h % 300), 'USD', ['card', 'card', 'pix', 'boleto'][1 + cityHash64(number, 30) % 4],
         concat('cus_', toString(cityHash64(number, 31) % 20000)),
         if(h % 3 = 0, '', concat('sub_', toString(cityHash64(number, 32) % {subscriptions:UInt32}))),
         ts, if(h % 10 = 8, ['card_declined', 'insufficient_funds', 'expired_card'][1 + h % 3], ''), ts,
         if(h % 500 = 0, 'lost', ''), NULL, ['Starter', 'Pro', 'Team', 'Business'][1 + h % 4],
         ['BR', 'US', 'PT', 'DE', 'IN', 'AR'][1 + cityHash64(number, 10) % 6]
       FROM (SELECT number, ${P} AS p, ${TS} AS ts, cityHash64(number, 3) AS h
             FROM numbers(${offset}, ${size}))`,
      { ...params, subscriptions: scale.subscriptions },
    )
  })
  await chunks('subscriptions', scale.subscriptions, async (offset, size) => {
    await run(
      `INSERT INTO subscriptions (org_id, project_id, connection_id, gateway, id, status, mrr, currency,
         customer, started_at, canceled_at, updated_at, end_reason, trial_end, plan, store,
         cancel_reason)
       SELECT {org:UUID}, {projects:Array(UUID)}[p], {money:UUID}, 'stripe', concat('sub_', toString(number)),
         if(gone, 'canceled', ['active', 'active', 'active', 'past_due', 'trialing'][1 + h % 5]),
         [900, 1900, 4900, 9900][1 + h % 4], 'USD', concat('cus_', toString(number % 20000)), ts,
         if(gone, ts + toIntervalDay(1 + h % 60), NULL), ts,
         if(gone, ['cancellation_requested', 'payment_failed', 'payment_disputed'][1 + h % 3], ''),
         if(h % 5 = 4, ts + toIntervalDay(14), NULL), ['Starter', 'Pro', 'Team', 'Business'][1 + h % 4],
         '', if(gone, ['too_expensive', 'missing_features', 'switched_service', ''][1 + h % 4], '')
       FROM (SELECT number, ${P} AS p, ${TS} AS ts, cityHash64(number, 3) AS h,
               cityHash64(number, 33) % 4 = 0 AS gone
             FROM numbers(${offset}, ${size}))`,
      params,
    )
  })

  // Every product's e-mails through the Resend account, from its own sender.
  await chunks('email_events', scale.emails, async (offset, size) => {
    await run(
      `INSERT INTO email_events (org_id, connection_id, provider, key, message_id, type, at,
         received_at, sender, from_address, recipient_domain, recipient_hash, subject, tag, bounce,
         detail, body)
       SELECT {org:UUID}, {mail:UUID}, 'resend', concat('k-', toString(number)),
         concat('m-', toString(intDiv(number, 3))),
         ['sent', 'delivered', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'failed',
           'delayed', 'sent'][1 + h % 10], ts, ts, {senders:Array(String)}[p], {senders:Array(String)}[p],
         ['gmail.com', 'outlook.com', 'yahoo.com', 'example.org'][1 + h % 4],
         lower(hex(cityHash64(number, 34))), ['Welcome', 'Your receipt', 'Reset your password'][1 + h % 3],
         ['welcome', 'receipt', 'password'][1 + h % 3], if(h % 10 = 5, 'hard', ''), '', ''
       FROM (SELECT number, ${P} AS p, ${TS} AS ts, cityHash64(number, 3) AS h
             FROM numbers(${offset}, ${size}))`,
      params,
    )
  })

  // History from another tool, one row per product, day, kind and value, as an import writes.
  const kinds = [
    ['total', ''],
    ...['/', '/pricing', '/docs', '/blog', '/sign-up', '/app', '/features', '/about'].flatMap(
      (path) => [
        ['page', path],
        ['entry', path],
        ['exit', path],
      ],
    ),
    ...[
      ['Direct / None', ''],
      ['Google', 'google.com'],
      ['Hacker News', 'news.ycombinator.com'],
      ['Twitter', 't.co'],
      ['Newsletter', ''],
    ].map(([v, host]) => ['source', v, host]),
    ...['BR', 'US', 'PT', 'DE', 'IN', 'AR'].map((v) => ['country', v]),
    ...['Desktop', 'Mobile', 'Tablet'].map((v) => ['device', v]),
    ...['Chrome', 'Safari', 'Firefox', 'Edge'].map((v) => ['browser', v]),
    ...['Mac', 'Windows', 'iOS', 'Android', 'GNU/Linux'].map((v) => ['os', v]),
  ]
  const importIds = await pool.query<{ id: string; project_id: string }>(
    'select id, project_id from traffic_import where org_id = $1',
    [org.id],
  )
  const importOf = new Map(importIds.rows.map((row) => [row.project_id, row.id]))
  await chunks(
    'imported_traffic',
    products.length * scale.importedDays * kinds.length,
    async (offset, size) => {
      await run(
        `INSERT INTO imported_traffic (org_id, project_id, import_id, day, kind, value, referrer_host,
           utm_source, utm_medium, utm_campaign, visitors, pageviews, visits, bounces, duration, events,
           raw)
         SELECT {org:UUID}, {projects:Array(UUID)}[p], {imports:Array(UUID)}[p],
           today() - {first:UInt32} - d, {kinds:Array(String)}[k], {values:Array(String)}[k],
           {hosts:Array(String)}[k], '', '', '',
           v, v * 3, v + v % 7, intDiv(v, 2), v * 60, 0, ''
         FROM (SELECT number, 1 + number % {products:UInt32} AS p,
                 intDiv(number, {products:UInt32}) % {days:UInt32} AS d,
                 1 + intDiv(number, {products:UInt32} * {days:UInt32}) AS k,
                 toUInt64(intDiv(20 + cityHash64(number, 35) % 400, p)) AS v
               FROM numbers(${offset}, ${size}))`,
        {
          org: org.id,
          projects: params.projects,
          imports: products.map((p) => importOf.get(p.id) ?? ''),
          first: scale.days + 1,
          products: products.length,
          days: scale.importedDays,
          kinds: kinds.map(([kind]) => kind),
          values: kinds.map(([, value]) => value),
          hosts: kinds.map(([, , host]) => host ?? ''),
        },
      )
    },
  )

  // One check per monitor every `uptimeEverySeconds`, all through the period.
  const perMonitor = Math.floor(params.seconds / scale.uptimeEverySeconds)
  const monitorCount = params.monitors.length
  await chunks('uptime_checks', perMonitor * monitorCount, async (offset, size) => {
    await run(
      `INSERT INTO uptime_checks (org_id, project_id, monitor_id, timestamp, up, status_code,
         duration_ms, error, cert_days, region, location)
       SELECT {org:UUID}, {projects:Array(UUID)}[1 + intDiv(m - 1, 3)], {monitors:Array(UUID)}[m],
         now64(3) - toIntervalSecond(intDiv(number, ${monitorCount}) * ${scale.uptimeEverySeconds}),
         toUInt8(h % 500 != 0), if(h % 500 != 0, 200, 503), toUInt32(80 + h % 400),
         if(h % 500 != 0, '', 'HTTP 503'), 60, 'local', ''
       FROM (SELECT number, 1 + number % ${monitorCount} AS m, cityHash64(number, 3) AS h
             FROM numbers(${offset}, ${size}))`,
      params,
    )
  })

  // One part per partition, so the rows a query reads are the same on every
  // machine: without it, how inserts were split into parts decides them.
  const started = Date.now()
  const tables = await clickhouse.query({
    query: `SELECT name FROM system.tables
            WHERE database = currentDatabase() AND engine LIKE '%MergeTree' ORDER BY name`,
    format: 'JSONEachRow',
  })
  for (const { name } of await tables.json<{ name: string }>()) {
    await clickhouse.command({
      query: `OPTIMIZE TABLE \`${name}\` FINAL`,
      clickhouse_settings: { alter_sync: '2' },
    })
  }
  console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  parts merged`)

  console.log(`
Seed done. Sign in as ${SEED.email}.`)
  await pool.end()
  await clickhouse.close()
}

/** Inserts `total` rows in parts small enough for a CI machine's memory. */
async function chunks(
  table: string,
  total: number,
  insert: (offset: number, size: number) => Promise<void>,
) {
  const size = 2_000_000
  for (let offset = 0; offset < total; offset += size) {
    await insert(offset, Math.min(size, total - offset))
  }
  step(`${table}: ${total.toLocaleString('en')} rows`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
