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
