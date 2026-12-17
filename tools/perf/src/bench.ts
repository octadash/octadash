/**
 * Times every case of cases.ts against a running panel filled by the seed and
 * compares it with budgets.json: the 95th percentile of the time to the whole
 * answer, and the rows and queries ClickHouse ran for it. Fails (exit 1) when a
 * case goes over its budget, so a query that stops using an index, or a page
 * that starts reading months it does not show, is caught in CI.
 *
 *   OCTADASH_URL=http://127.0.0.1:3000 DATABASE_URL=... CLICKHOUSE_URL=... \
 *     pnpm --filter @octadash/perf bench [--scale ci|full] [--runs 5] [--only traffic] \
 *       [--update] [--report out.md] [--time-advisory]
 *
 * `--time-advisory` (CI) reports a slow time as a warning and fails only on
 * work: shared runners vary too much in speed for time alone to fail a build.
 *
 * `--update` writes the budgets from this run, with headroom: run it on purpose,
 * when a change makes a screen do more for a reason, and say why in the PR.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { createApiToken, createClickHouse, createDb, TOKEN_PRESETS } from '@octadash/db'
import { type Budgets, budgetFor, check, type Measure, percentile, table } from './budgets'
import { CASES, type Case, fill } from './cases'
import { SEED } from './scale'

const { values: opts } = parseArgs({
  options: {
    scale: { type: 'string', default: 'ci' },
    runs: { type: 'string', default: '5' },
    only: { type: 'string' },
    update: { type: 'boolean', default: false },
    report: { type: 'string' },
    'time-advisory': { type: 'boolean', default: false },
  },
})

const env = (name: string) => {
  const value = process.env[name]
  if (!value) {
    console.error(`Missing ${name}.`)
    process.exit(2)
  }
  return value
}

const base = env('OCTADASH_URL').replace(/\/+$/, '')
const { db, pool } = createDb(env('DATABASE_URL'), { applicationName: 'octadash-perf' })
const clickhouse = createClickHouse(env('CLICKHOUSE_URL'), { applicationName: 'octadash-perf' })
const budgetsFile = new URL('../budgets.json', import.meta.url)
const runs = Math.max(1, Number(opts.runs))

async function signIn(): Promise<string> {
  const response = await fetch(`${base}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ email: SEED.email, password: SEED.password }),
  })
  if (!response.ok) throw new Error(`Sign in failed: ${response.status}. Did the seed run?`)
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

/** The records the cases point at, from the seed's busiest product. */
async function placeholders(orgId: string): Promise<Record<string, string>> {
  const big = await pool.query<{ id: string; slug: string }>(
    `select p.id, p.slug from project p join error_issue i on i.project_id = p.id
     where p.org_id = $1 group by p.id, p.slug order by p.created_at limit 1`,
    [orgId],
  )
  const product = big.rows[0]
  if (!product) throw new Error('No product: run the seed first.')
  const issue = await pool.query<{ id: string }>(
    `select i.id from error_issue i where i.project_id = $1 order by i.fingerprint limit 1`,
    [product.id],
  )
  const incident = await pool.query<{ id: string }>(
    `select id from incident where project_id = $1 order by started_at desc limit 1`,
    [product.id],
  )
  const trace = await clickhouse.query({
    query: `SELECT trace_id FROM spans WHERE org_id = {org:UUID} AND project_id = {p:UUID}
            AND parent_span_id = '' ORDER BY timestamp DESC LIMIT 1`,
    query_params: { org: orgId, p: product.id },
    format: 'JSONEachRow',
  })
  const [span] = await trace.json<{ trace_id: string }>()
  const day = (d: Date) => d.toISOString().slice(0, 10)
  return {
    big: product.slug,
    issue: issue.rows[0]?.id ?? '',
    incident: incident.rows[0]?.id ?? '',
    trace: span?.trace_id ?? '',
    today: day(new Date()),
    from90: day(new Date(Date.now() - 89 * 86_400_000)),
    from365: day(new Date(Date.now() - 364 * 86_400_000)),
  }
}

async function load(item: Case, cookie: string, token: string): Promise<number> {
  const started = performance.now()
  const response =
    item.kind === 'page'
      ? await fetch(`${base}${item.target}`, { headers: { cookie }, redirect: 'manual' })
      : await fetch(`${base}/api/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: item.target, arguments: item.args ?? {} },
          }),
        })
  const body = await response.text()
  const ms = performance.now() - started
  if (response.status !== 200 || (item.kind === 'mcp' && body.includes('"isError":true'))) {
    throw new Error(`${item.name}: ${response.status} ${body.slice(0, 300)}`)
  }
  return ms
}

let noQueryLog = false

/**
 * Rows and queries the panel sent to ClickHouse between two moments. A
 * ClickHouse without `system.query_log` (some local setups turn it off) gives
 * times only, and says so once.
 */
async function clickhouseWork(from: Date, to: Date) {
  if (noQueryLog) return { queries: 0, rows: 0 }
  await clickhouse.command({ query: 'SYSTEM FLUSH LOGS' })
  const result = await clickhouse
    .query({
      query: `SELECT count() AS queries, sum(read_rows) AS rows
            FROM system.query_log
            WHERE type = 'QueryFinish' AND event_time_microseconds >= {from:DateTime64(6)}
              AND event_time_microseconds <= {to:DateTime64(6)}
              AND http_user_agent LIKE '%octadash-web%'`,
      query_params: {
        from: from.toISOString().replace('T', ' ').replace('Z', ''),
        to: to.toISOString().replace('T', ' ').replace('Z', ''),
      },
      format: 'JSONEachRow',
    })
    .catch((error: unknown) => {
      if (!String(error).includes('query_log')) throw error
      noQueryLog = true
      console.warn('ClickHouse has no system.query_log here: times only, no rows or queries.')
      return null
    })
  if (!result) return { queries: 0, rows: 0 }
  const [row] = await result.json<{ queries: string; rows: string }>()
  return { queries: Number(row?.queries ?? 0), rows: Number(row?.rows ?? 0) }
}

async function main() {
  const org = await pool.query<{ id: string; user_id: string }>(
    `select m."organizationId" as id, m."userId" as user_id from auth_member m
     join auth_user u on u.id = m."userId" where u.email = $1 limit 1`,
    [SEED.email],
  )
  const owner = org.rows[0]
  if (!owner) throw new Error('No seed organization: run the seed first.')
  const cookie = await signIn()
  const token = await createApiToken(db, owner.id, owner.user_id, 'Perf bench', TOKEN_PRESETS.read)
  const vars = await placeholders(owner.id)
  const cases = CASES.filter((c) => !opts.only || c.name.includes(opts.only)).map((c) =>
    fill(c, vars),
  )

  const measures: Measure[] = []
  for (const item of cases) {
    await load(item, cookie, token) // warm up: the first load compiles and fills caches
    const times: number[] = []
    const from = new Date()
    for (let i = 0; i < runs; i++) times.push(await load(item, cookie, token))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const work = await clickhouseWork(from, new Date())
    measures.push({
      name: item.name,
      p50: percentile(times, 50),
      p95: percentile(times, 95),
      rows: Math.round(work.rows / runs),
      queries: Math.round(work.queries / runs),
    })
    const last = measures[measures.length - 1]
    console.log(
      `${item.name.padEnd(24)} p50 ${last?.p50.toFixed(0).padStart(6)} ms  p95 ${last?.p95.toFixed(0).padStart(6)} ms  ${last?.queries} queries  ${last?.rows.toLocaleString('en')} rows`,
    )
  }

  const scale = opts.scale ?? 'ci'
  const budgets: Budgets = JSON.parse(await readFile(budgetsFile, 'utf8').catch(() => '{}'))
  if (opts.update) {
    budgets[scale] = {
      ...budgets[scale],
      ...Object.fromEntries(measures.map((m) => [m.name, budgetFor(m)])),
    }
    await writeFile(budgetsFile, `${JSON.stringify(budgets, null, 2)}\n`)
    console.log(`\nBudgets for "${scale}" written to budgets.json.`)
  }
  const results = check(measures, budgets[scale] ?? {})
  // What --update would write: for a new screen, or after a change on purpose.
  const measured = JSON.stringify(Object.fromEntries(measures.map((m) => [m.name, budgetFor(m)])))
  const report = `${table(results)}\n\n<details><summary>Budgets from this run</summary>\n\n\`\`\`json\n${measured}\n\`\`\`\n</details>`
  console.log(`\n${report}`)
  if (opts.report) await writeFile(opts.report, `${report}\n`)

  await pool.end()
  await clickhouse.close()
  const slow = results.filter((r) => r.slow.length > 0)
  for (const r of slow) {
    const line = `${r.name}: ${r.slow.join(', ')}`
    console.warn(opts['time-advisory'] ? `::warning title=Slower than budget::${line}` : line)
  }
  const over = results.filter(
    (r) => r.over.length > 0 || (!opts['time-advisory'] && r.slow.length > 0),
  )
  if (over.length > 0) {
    console.error(
      `\n${over.length} over budget: ${over.map((r) => `${r.name} (${[...r.over, ...r.slow].join(', ')})`).join('; ')}`,
    )
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
