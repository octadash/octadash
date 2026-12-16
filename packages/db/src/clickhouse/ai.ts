import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'
import { stamped } from './inserted'

/** One model call, as the worker writes it to `ai_calls`. */
export interface AiCallRow {
  org_id: string
  project_id: string
  source_id: string
  /** UTC, "2026-11-28 12:00:00.000". */
  timestamp: string
  /** otel, openrouter (OpenRouter Broadcast) or posthog. */
  origin: string
  provider: string
  model: string
  /** chat, embeddings, generate_content... as the app named it; empty when it did not. */
  operation: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  /** Millionths of a US dollar. */
  cost_micros: number
  /** sent (by the app), list (the price list) or none (a model the list does not have). */
  priced: 'sent' | 'list' | 'none'
  duration_ms: number
  is_error: number
  trace_id: string
  span_id: string
  /** The app's customer (`$customer`, `octadash.customer`); empty when it did not say. */
  customer?: string
  /**
   * The generation id (OpenRouter's `gen-...`, or the provider's response id);
   * empty when the span or event carried none. Queries count each id once.
   */
  generation_id?: string
  /** The person: the same hash as `events.distinct_id`; empty when the app did not say. */
  person?: string
  /** The feature of the app that made the call (`$ai_span_name`, `ai.telemetry.functionId`). */
  feature?: string
  /** The session or conversation (`$ai_session_id`, `gen_ai.conversation.id`). */
  session?: string
  /** The agent (`gen_ai.agent.name`). */
  agent?: string
  reasoning_tokens?: number
  /** Milliseconds to the first token of a streamed answer; 0 when unknown. */
  first_token_ms?: number
  /** text, embedding, image or audio; empty when unknown. */
  modality?: string
  /** 1 when the provider refused the call for a rate limit (429). */
  rate_limited?: number
  /** 1 when a model other than the one asked for answered. */
  fallback?: number
  /** The prompt the app used (`octadash.prompt`, `$ai_prompt_name`); empty when it did not say. */
  prompt?: string
  /** Its version (`octadash.prompt_version`, `$ai_prompt_version`), as the app names it. */
  prompt_version?: string
}

const SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`

/**
 * `ai_calls` with each generation counted once, for a FROM clause. One call
 * can arrive twice (OpenRouter Broadcast and the app's own report): rows with
 * the same generation id in a product become one, taking the tokens and cost
 * of the row that carries a sent cost, OpenRouter's first (what it billed),
 * and the customer of whichever row named one. Rows without an id count each.
 */
export function aiCallsOnce(where: string): string {
  return `(
    SELECT project_id, timestamp, origin, provider, model, input_tokens, output_tokens,
      cache_read_tokens, cost_micros, priced, is_error, customer, generation_id,
      person, feature, session, agent, reasoning_tokens, first_token_ms, modality,
      rate_limited, fallback, duration_ms, trace_id, prompt, prompt_version
    FROM ai_calls WHERE (${where}) AND generation_id = ''
    UNION ALL
    SELECT project_id, min(t) AS timestamp, argMax(o, rank) AS origin, argMax(pr, rank) AS provider,
      argMax(m, rank) AS model, argMax(it, rank) AS input_tokens, argMax(ot, rank) AS output_tokens,
      argMax(crt, rank) AS cache_read_tokens, argMax(cm, rank) AS cost_micros,
      argMax(pd, rank) AS priced, max(e) AS is_error, max(c) AS customer, generation_id,
      max(pe) AS person, max(fe) AS feature, max(se) AS session, max(ag) AS agent,
      max(rt) AS reasoning_tokens, max(ft) AS first_token_ms, max(mo) AS modality,
      max(rl) AS rate_limited, max(fb) AS fallback, max(du) AS duration_ms,
      max(tr) AS trace_id, max(pm) AS prompt, max(pv) AS prompt_version
    FROM (
      SELECT project_id, generation_id, timestamp AS t, origin AS o, provider AS pr, model AS m,
        input_tokens AS it, output_tokens AS ot, cache_read_tokens AS crt, cost_micros AS cm,
        priced AS pd, is_error AS e, customer AS c, person AS pe, feature AS fe, session AS se,
        agent AS ag, reasoning_tokens AS rt, first_token_ms AS ft, modality AS mo,
        rate_limited AS rl, fallback AS fb, duration_ms AS du, trace_id AS tr, prompt AS pm,
        prompt_version AS pv,
        toUInt8(priced = 'sent') * 2 + toUInt8(origin = 'openrouter') AS rank
      FROM ai_calls WHERE (${where}) AND generation_id != ''
    )
    GROUP BY project_id, generation_id
  )`
}

export async function insertAiCalls(client: ClickHouseClient, rows: AiCallRow[], token?: string) {
  if (rows.length === 0) return
  await client.insert({
    table: 'ai_calls',
    values: stamped(rows),
    format: 'JSONEachRow',
    clickhouse_settings: token ? { insert_deduplication_token: `${token}:ai` } : {},
  })
}

/** A verdict on one AI answer (ClickHouse migration 0029). */
export interface AiRatingRow {
  org_id: string
  project_id: string
  source_id: string
  /** UTC, "2026-11-28 12:00:00.000". */
  timestamp: string
  /** posthog (`$ai_metric`, `$ai_feedback`), octadash (`$ai_rating`) or otel. */
  origin: string
  trace_id: string
  generation_id: string
  /** What was rated: `quality`, `helpful`, `feedback`... as the app named it. */
  name: string
  value: number | null
  label: string
  /** 1 good, 0 bad, -1 no verdict (a comment, a middle score). */
  verdict: number
  /** The person: the same hash as `events.distinct_id`; empty when not said. */
  person: string
}

export async function insertAiRatings(
  client: ClickHouseClient,
  rows: AiRatingRow[],
  token?: string,
) {
  if (rows.length === 0) return
  await client.insert({
    table: 'ai_ratings',
    values: stamped(rows),
    format: 'JSONEachRow',
    clickhouse_settings: token ? { insert_deduplication_token: `${token}:ai-ratings` } : {},
  })
}

export interface AiScope {
  orgId: string
  projectIds: string[]
  from: Date
  to: Date
}

/** What one product spent on one model in the period. */
export interface AiModelUse {
  projectId: string
  provider: string
  model: string
  calls: number
  errors: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** US dollars, from what the app sent and the price list. */
  cost: number
  /** Calls of a model the price list does not have: their tokens count, their cost does not. */
  unpriced: number
}

/** Model calls per product and model in the period, the most expensive first. */
export async function aiModelUse(client: ClickHouseClient, scope: AiScope): Promise<AiModelUse[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, provider, model,
        count() AS calls, countIf(is_error = 1) AS errors,
        sum(input_tokens) AS input, sum(output_tokens) AS output,
        sum(cache_read_tokens) AS cache_read, sum(cost_micros) AS micros,
        countIf(priced = 'none') AS unpriced
      FROM ${aiCallsOnce(SCOPE)}
      GROUP BY project_id, provider, model
      ORDER BY micros DESC, calls DESC`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    provider: string
    model: string
    calls: string
    errors: string
    input: string
    output: string
    cache_read: string
    micros: string
    unpriced: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    provider: r.provider,
    model: r.model,
    calls: Number(r.calls),
    errors: Number(r.errors),
    inputTokens: Number(r.input),
    outputTokens: Number(r.output),
    cacheReadTokens: Number(r.cache_read),
    cost: Number(r.micros) / 1e6,
    unpriced: Number(r.unpriced),
  }))
}

/** What one product's model calls cost on one day. */
export interface AiDayCost {
  projectId: string
  /** "2026-11-28", in the time zone asked for. */
  day: string
  /** US dollars, from what the app sent and the price list. */
  cost: number
}

/**
 * Model call cost per product and day, in a time zone: what Costs counts on
 * the days a provider bill does not cover yet.
 */
export async function aiDayCosts(
  client: ClickHouseClient,
  scope: AiScope,
  timeZone: string,
): Promise<AiDayCost[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, toString(toDate(timestamp, {tz:String})) AS day,
        sum(cost_micros) AS micros
      FROM ${aiCallsOnce(SCOPE)}
      GROUP BY project_id, day
      HAVING micros > 0`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
      tz: timeZone,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; day: string; micros: string }>()
  return rows.map((r) => ({ projectId: r.project, day: r.day, cost: Number(r.micros) / 1e6 }))
}

/** A product that received model calls both from OpenRouter Broadcast and from the app. */
export interface AiCallPaths {
  projectId: string
  /** Calls OpenRouter Broadcast sent. */
  broadcast: number
  /** Calls the app reported itself (OpenTelemetry spans or PostHog events). */
  app: number
  /** Calls of both paths with no generation id: these cannot be matched and may count twice. */
  withoutId: number
}

/**
 * Products that received calls both ways in the period. Each path alone is
 * fine; both together count a call twice unless both carry its generation id.
 */
export async function aiCallPaths(
  client: ClickHouseClient,
  scope: AiScope,
): Promise<AiCallPaths[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, countIf(origin = 'openrouter') AS broadcast,
        countIf(origin != 'openrouter') AS app, countIf(generation_id = '') AS without_id
      FROM ai_calls
      WHERE ${SCOPE}
      GROUP BY project_id
      HAVING broadcast > 0 AND app > 0`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    broadcast: string
    app: string
    without_id: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    broadcast: Number(r.broadcast),
    app: Number(r.app),
    withoutId: Number(r.without_id),
  }))
}
