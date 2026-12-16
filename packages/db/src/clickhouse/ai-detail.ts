import type { ClickHouseClient } from '@clickhouse/client'
import { type AiScope, aiCallsOnce } from './ai'
import { toClickHouseTime } from './events'

/**
 * Model calls taken apart: by who and what made them, how fast they answer,
 * and the tools agents call. Each generation counts once (aiCallsOnce).
 */

const SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`

/** What the calls can be grouped by. */
export const AI_GROUPS = ['feature', 'person', 'session', 'agent', 'customer', 'modality'] as const
export type AiGroup = (typeof AI_GROUPS)[number]

export interface AiGroupRow {
  projectId: string
  /** The person hash, the feature name, the session id...; empty for calls that did not say. */
  key: string
  calls: number
  errors: number
  inputTokens: number
  outputTokens: number
  /** US dollars. */
  cost: number
}

const params = (scope: AiScope) => ({
  org: scope.orgId,
  projects: scope.projectIds,
  from: toClickHouseTime(scope.from),
  to: toClickHouseTime(scope.to),
})

/**
 * Cost per person, feature, session, agent, customer or kind of output, the
 * most expensive first, up to `limit` per product. Calls that did not say
 * come as one row with an empty key, so the rows always add up to the total.
 */
export async function aiByGroup(
  client: ClickHouseClient,
  scope: AiScope,
  group: AiGroup,
  limit = 20,
): Promise<AiGroupRow[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, toString(${group}) AS key,
        count() AS calls, countIf(is_error = 1) AS errors,
        sum(input_tokens) AS input, sum(output_tokens) AS output, sum(cost_micros) AS micros
      FROM ${aiCallsOnce(SCOPE)}
      GROUP BY project_id, key
      ORDER BY micros DESC, calls DESC
      LIMIT {limit:UInt32} BY project_id`,
    query_params: { ...params(scope), limit },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    key: string
    calls: string
    errors: string
    input: string
    output: string
    micros: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    key: r.key,
    calls: Number(r.calls),
    errors: Number(r.errors),
    inputTokens: Number(r.input),
    outputTokens: Number(r.output),
    cost: Number(r.micros) / 1e6,
  }))
}

/** How one product's calls to one model answered. */
export interface AiPerformance {
  projectId: string
  model: string
  calls: number
  /** Milliseconds, median and 95th percentile; null with no timed call. */
  latencyP50: number | null
  latencyP95: number | null
  /** Milliseconds to the first token of streamed answers, median; null when none said. */
  firstTokenP50: number | null
  /** Output tokens a second after the first token, median; null when unknown. */
  tokensPerSecond: number | null
  inputTokens: number
  cacheReadTokens: number
  reasoningTokens: number
  /** Calls refused for a rate limit, and answered by another model than asked. */
  rateLimited: number
  fallbacks: number
  errors: number
}

const finite = (value: unknown) => {
  const n = Number(value)
  return value === null || value === undefined || !Number.isFinite(n) ? null : n
}

/** Latency, first token, speed, cache, reasoning, rate limits and fallbacks per product and model. */
export async function aiPerformance(
  client: ClickHouseClient,
  scope: AiScope,
): Promise<AiPerformance[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, model, count() AS calls,
        quantileTDigestIf(0.5)(duration_ms, duration_ms > 0) AS latency_p50,
        quantileTDigestIf(0.95)(duration_ms, duration_ms > 0) AS latency_p95,
        quantileTDigestIf(0.5)(first_token_ms, first_token_ms > 0) AS first_p50,
        quantileTDigestIf(0.5)(output_tokens / ((duration_ms - first_token_ms) / 1000),
          duration_ms > first_token_ms AND output_tokens > 0) AS speed,
        sum(input_tokens) AS input, sum(cache_read_tokens) AS cache_read,
        sum(reasoning_tokens) AS reasoning, sum(rate_limited) AS limited,
        sum(fallback) AS fallbacks, countIf(is_error = 1) AS errors
      FROM ${aiCallsOnce(SCOPE)}
      GROUP BY project_id, model
      ORDER BY calls DESC`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string | number | null>>()
  return rows.map((r) => ({
    projectId: String(r.project),
    model: String(r.model),
    calls: Number(r.calls),
    latencyP50: finite(r.latency_p50),
    latencyP95: finite(r.latency_p95),
    firstTokenP50: finite(r.first_p50),
    tokensPerSecond: finite(r.speed),
    inputTokens: Number(r.input),
    cacheReadTokens: Number(r.cache_read),
    reasoningTokens: Number(r.reasoning),
    rateLimited: Number(r.limited),
    fallbacks: Number(r.fallbacks),
    errors: Number(r.errors),
  }))
}

/** One tool an agent called, from the traces. */
export interface AiToolUse {
  projectId: string
  tool: string
  /** `mcp` for a tool of an MCP server, `function` for the app's own. */
  kind: 'mcp' | 'function'
  calls: number
  errors: number
  /** Milliseconds, median and 95th percentile. */
  durationP50: number | null
  durationP95: number | null
}

/**
 * Tool calls in the traces: `execute_tool` spans (gen_ai) and MCP client
 * calls (`mcp.method.name` = tools/call), by tool, the most called first.
 */
export async function aiTools(client: ClickHouseClient, scope: AiScope): Promise<AiToolUse[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, tool, tool_kind, count() AS calls,
        countIf(failed) AS errors,
        quantileTDigest(0.5)(ms) AS p50, quantileTDigest(0.95)(ms) AS p95
      FROM (
        SELECT project_id,
          coalesce(nullIf(attributes['gen_ai.tool.name'], ''), nullIf(attributes['mcp.tool.name'], ''),
            nullIf(attributes['mcp.request.params.name'], ''), name) AS tool,
          if(attributes['mcp.method.name'] != '' OR attributes['gen_ai.tool.type'] = 'mcp',
            'mcp', 'function') AS tool_kind,
          status_code = 'error' OR attributes['error.type'] != '' AS failed,
          duration_ns / 1e6 AS ms
        FROM spans
        WHERE ${SCOPE}
          AND (attributes['gen_ai.operation.name'] = 'execute_tool'
            OR attributes['mcp.method.name'] = 'tools/call')
      )
      GROUP BY project_id, tool, tool_kind
      ORDER BY calls DESC
      LIMIT 50 BY project_id`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string | number | null>>()
  return rows.map((r) => ({
    projectId: String(r.project),
    tool: String(r.tool),
    kind: r.tool_kind === 'mcp' ? 'mcp' : 'function',
    calls: Number(r.calls),
    errors: Number(r.errors),
    durationP50: finite(r.p50),
    durationP95: finite(r.p95),
  }))
}

/** One prompt version of a feature on one model: how it costs, answers and is rated. */
export interface AiPromptVersion {
  projectId: string
  feature: string
  prompt: string
  /** Empty for calls that named no version. */
  version: string
  model: string
  calls: number
  errors: number
  /** US dollars. */
  cost: number
  /** Milliseconds, median; null with no timed call. */
  latencyP50: number | null
  /** First and last call of this version in the period. */
  firstAt: Date
  lastAt: Date
  /** Verdicts on its answers: good, bad, and ratings without one. */
  good: number
  bad: number
  unrated: number
}

const iso = (time: string) => new Date(`${time.replace(' ', 'T')}Z`)

/**
 * Calls per feature, prompt, prompt version and model, with the ratings of
 * their answers: a rating names the answer by its generation id, or by its
 * trace (then it goes to the trace's last call). The newest versions first,
 * up to `limit` per product; calls that named no prompt come as a row too.
 */
export async function aiPromptVersions(
  client: ClickHouseClient,
  scope: AiScope,
  limit = 30,
): Promise<AiPromptVersion[]> {
  if (scope.projectIds.length === 0) return []
  const calls = client
    .query({
      query: `SELECT toString(project_id) AS project, feature, prompt, prompt_version AS version,
          model, count() AS calls, countIf(is_error = 1) AS errors, sum(cost_micros) AS micros,
          quantileTDigestIf(0.5)(duration_ms, duration_ms > 0) AS p50,
          min(timestamp) AS first_at, max(timestamp) AS last_at
        FROM ${aiCallsOnce(SCOPE)}
        GROUP BY project_id, feature, prompt, version, model
        ORDER BY first_at DESC
        LIMIT {limit:UInt32} BY project_id`,
      query_params: { ...params(scope), limit },
      format: 'JSONEachRow',
    })
    .then((r) => r.json<Record<string, string | number | null>>())
  const ratings = client
    .query({
      query: `SELECT project, feature, prompt, version, model,
          sum(good) AS good, sum(bad) AS bad, sum(none) AS none
        FROM (
          SELECT toString(r.project_id) AS project, c.feature AS feature, c.prompt AS prompt,
            c.prompt_version AS version, c.model AS model, r.good, r.bad, r.none
          FROM (
            SELECT project_id, generation_id, countIf(verdict = 1) AS good,
              countIf(verdict = 0) AS bad, countIf(verdict = -1) AS none
            FROM ai_ratings WHERE ${SCOPE} AND generation_id != ''
            GROUP BY project_id, generation_id
          ) AS r
          INNER JOIN (
            SELECT project_id, generation_id, any(feature) AS feature, any(prompt) AS prompt,
              any(prompt_version) AS prompt_version, any(model) AS model
            FROM ${aiCallsOnce(SCOPE)} WHERE generation_id != ''
            GROUP BY project_id, generation_id
          ) AS c ON r.project_id = c.project_id AND r.generation_id = c.generation_id
          UNION ALL
          SELECT toString(r.project_id) AS project, c.feature AS feature, c.prompt AS prompt,
            c.prompt_version AS version, c.model AS model, r.good, r.bad, r.none
          FROM (
            SELECT project_id, trace_id, countIf(verdict = 1) AS good,
              countIf(verdict = 0) AS bad, countIf(verdict = -1) AS none
            FROM ai_ratings WHERE ${SCOPE} AND generation_id = '' AND trace_id != ''
            GROUP BY project_id, trace_id
          ) AS r
          INNER JOIN (
            SELECT project_id, trace_id, argMax(feature, timestamp) AS feature,
              argMax(prompt, timestamp) AS prompt,
              argMax(prompt_version, timestamp) AS prompt_version,
              argMax(model, timestamp) AS model
            FROM ${aiCallsOnce(SCOPE)} WHERE trace_id != ''
            GROUP BY project_id, trace_id
          ) AS c ON r.project_id = c.project_id AND r.trace_id = c.trace_id
        )
        GROUP BY project, feature, prompt, version, model`,
      query_params: params(scope),
      format: 'JSONEachRow',
    })
    .then((r) => r.json<Record<string, string | number>>())
  const [callRows, ratingRows] = await Promise.all([calls, ratings])
  const key = (r: Record<string, unknown>) =>
    [r.project, r.feature, r.prompt, r.version, r.model].map(String).join('\u0000')
  const rated = new Map(ratingRows.map((r) => [key(r), r]))
  return callRows.map((r) => {
    const rating = rated.get(key(r))
    return {
      projectId: String(r.project),
      feature: String(r.feature),
      prompt: String(r.prompt),
      version: String(r.version),
      model: String(r.model),
      calls: Number(r.calls),
      errors: Number(r.errors),
      cost: Number(r.micros) / 1e6,
      latencyP50: finite(r.p50),
      firstAt: iso(String(r.first_at)),
      lastAt: iso(String(r.last_at)),
      good: Number(rating?.good ?? 0),
      bad: Number(rating?.bad ?? 0),
      unrated: Number(rating?.none ?? 0),
    }
  })
}

/** A trace where an agent may be going round in circles. */
export interface AiLoop {
  projectId: string
  traceId: string
  /** tool: the same tool called again and again in a row; calls: many model calls in one trace. */
  kind: 'tool' | 'calls'
  /** The tool, or the feature (or model) of the calls. */
  name: string
  /** Times in a row (tool) or model calls in the trace (calls). */
  times: number
  startedAt: Date
  /** What the trace's model calls cost, US dollars. */
  cost: number
}

/** A tool called this many times in a row in one trace looks like a loop. */
export const LOOP_TOOL_RUN = 10
/** This many model calls in one trace looks like a loop. */
export const LOOP_MODEL_CALLS = 50

/** The longest run of the same value in a row, and the value. */
export function longestRun(values: string[]): { value: string; times: number } {
  let best = { value: '', times: 0 }
  let run = 0
  for (let i = 0; i < values.length; i++) {
    run = i > 0 && values[i] === values[i - 1] ? run + 1 : 1
    if (run > best.times) best = { value: values[i] ?? '', times: run }
  }
  return best
}

/**
 * Traces that look like an agent loop: a tool called `LOOP_TOOL_RUN` times
 * or more in a row (`execute_tool` and MCP `tools/call` spans), or
 * `LOOP_MODEL_CALLS` model calls or more in one trace. The biggest first,
 * up to 20.
 */
export async function aiLoops(client: ClickHouseClient, scope: AiScope): Promise<AiLoop[]> {
  if (scope.projectIds.length === 0) return []
  const tools = client
    .query({
      query: `SELECT toString(project_id) AS project, trace_id,
          arrayMap(x -> x.2, arraySort(x -> x.1, groupArray(5000)((timestamp, tool)))) AS tools,
          min(timestamp) AS started
        FROM (
          SELECT project_id, trace_id, timestamp,
            coalesce(nullIf(attributes['gen_ai.tool.name'], ''), nullIf(attributes['mcp.tool.name'], ''),
              nullIf(attributes['mcp.request.params.name'], ''), name) AS tool
          FROM spans
          WHERE ${SCOPE} AND trace_id != ''
            AND (attributes['gen_ai.operation.name'] = 'execute_tool'
              OR attributes['mcp.method.name'] = 'tools/call')
        )
        GROUP BY project_id, trace_id
        HAVING count() >= {run:UInt32}
        ORDER BY count() DESC
        LIMIT 200`,
      query_params: { ...params(scope), run: LOOP_TOOL_RUN },
      clickhouse_settings: { date_time_output_format: 'iso' },
      format: 'JSONEachRow',
    })
    .then((r) => r.json<{ project: string; trace_id: string; tools: string[]; started: string }>())
  const calls = client
    .query({
      query: `SELECT toString(project_id) AS project, trace_id, count() AS calls,
          topK(1)(if(feature != '', feature, model))[1] AS name, min(timestamp) AS started
        FROM ${aiCallsOnce(SCOPE)}
        WHERE trace_id != ''
        GROUP BY project_id, trace_id
        HAVING calls >= {calls:UInt32}
        ORDER BY calls DESC
        LIMIT 20`,
      query_params: { ...params(scope), calls: LOOP_MODEL_CALLS },
      clickhouse_settings: { date_time_output_format: 'iso' },
      format: 'JSONEachRow',
    })
    .then((r) =>
      r.json<{ project: string; trace_id: string; calls: string; name: string; started: string }>(),
    )
  const [toolRows, callRows] = await Promise.all([tools, calls])
  const found: AiLoop[] = []
  for (const r of toolRows) {
    const run = longestRun(r.tools)
    if (run.times < LOOP_TOOL_RUN) continue
    found.push({
      projectId: r.project,
      traceId: r.trace_id,
      kind: 'tool',
      name: run.value,
      times: run.times,
      startedAt: new Date(r.started),
      cost: 0,
    })
  }
  for (const r of callRows) {
    if (found.some((f) => f.projectId === r.project && f.traceId === r.trace_id)) continue
    found.push({
      projectId: r.project,
      traceId: r.trace_id,
      kind: 'calls',
      name: r.name,
      times: Number(r.calls),
      startedAt: new Date(r.started),
      cost: 0,
    })
  }
  const loops = found.sort((a, b) => b.times - a.times).slice(0, 20)
  if (loops.length === 0) return loops
  const costs = await client
    .query({
      query: `SELECT toString(project_id) AS project, trace_id, sum(cost_micros) AS micros
        FROM ${aiCallsOnce(SCOPE)}
        WHERE trace_id IN {traces:Array(String)}
        GROUP BY project_id, trace_id`,
      query_params: { ...params(scope), traces: loops.map((l) => l.traceId) },
      format: 'JSONEachRow',
    })
    .then((r) => r.json<{ project: string; trace_id: string; micros: string }>())
  const cost = new Map(costs.map((c) => [`${c.project}:${c.trace_id}`, Number(c.micros) / 1e6]))
  return loops.map((l) => ({ ...l, cost: cost.get(`${l.projectId}:${l.traceId}`) ?? 0 }))
}
