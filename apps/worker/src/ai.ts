import { personId } from '@octadash/core'
import type { AiCallRow, AiRatingRow, EventRow, QueuedLog, QueuedSpan } from '@octadash/db'
import { aiCostMicros, aiPrice } from '@octadash/integrations'
import { customerOf } from './usage-costs'

/**
 * Model calls an app reported, for AI cost: OpenTelemetry `gen_ai` spans (the
 * Vercel AI SDK, OpenLLMetry, OpenInference and the official instrumentations
 * send them, and OpenRouter Broadcast sends one per request with no code in
 * the app) and PostHog `$ai_generation` and `$ai_embedding` events. What the
 * app or gateway sent as cost wins; otherwise the price list prices the tokens.
 */

/** Spans that wrap calls rather than make one: counting them would count twice. */
const WRAPPERS = new Set(['invoke_agent', 'create_agent', 'execute_tool', 'invoke_workflow'])

const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(n) && n > 0 ? n : 0
}
const first = (attributes: Record<string, string>, keys: string[]) => {
  for (const key of keys) if (attributes[key] !== undefined) return attributes[key]
  return undefined
}

/**
 * The cost a span carries, in US dollars: the standard `gen_ai.usage.cost`, or
 * OpenRouter's `gen_ai.usage.total_cost` (what OpenRouter billed, fees
 * included). With the person's own provider key (BYOK) OpenRouter's total is
 * only its fee and the provider bills the rest, so the list prices the tokens.
 */
function sentCost(a: Record<string, string>): number {
  const byok = first(a, [
    'span.metadata.openrouter_cost_allocation.is_byok',
    'span.metadata.openrouter_generation.is_byok',
  ])
  if (byok === 'true') return 0
  return num(first(a, ['gen_ai.usage.cost', 'gen_ai.usage.total_cost']))
}

/** OpenRouter answers `unknown` as the provider of a failed request. */
const known = (value: string | undefined) => (value && value !== 'unknown' ? value : undefined)

function priced(
  model: string,
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number },
  sentUsd: number,
) {
  if (sentUsd > 0) return { cost_micros: Math.round(sentUsd * 1e6), priced: 'sent' as const }
  const price = aiPrice(model)
  return price
    ? {
        cost_micros: aiCostMicros(tokens, price),
        priced: 'list' as const,
        provider: price.provider,
      }
    : { cost_micros: 0, priced: 'none' as const }
}

/**
 * The generation id of a call: OpenRouter's `gen-...` from Broadcast's
 * `gen_ai.response.id`, or what the app sent (`$ai_response_id`, or
 * `$ai_generation_id` set to the response id). Calls with the same id in a
 * product count once.
 */
function idOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 200) : ''
}

const text = (value: unknown, max = 100) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, max) : ''

/** The kind of output: from the output type the span names, or the operation. */
export function modalityOf(operation: string, outputType = ''): string {
  const o = `${outputType} ${operation}`.toLowerCase()
  if (o.includes('embed')) return 'embedding'
  if (o.includes('image')) return 'image'
  if (/speech|audio|transcri|voice|realtime/.test(o)) return 'audio'
  return 'text'
}

/**
 * A model other than the one asked for answered: a gateway fell back, or a
 * router picked. A dated version of the same model (gpt-4o and
 * gpt-4o-2024-08-06) and an `auto` request are not fallbacks.
 */
export function isFallback(requested: string | undefined, answered: string | undefined): boolean {
  if (!requested || !answered) return false
  // The model without its provider and without a date or version at the end.
  const base = (model: string) =>
    (model.toLowerCase().split('/').pop() ?? '').replace(
      /[-@:](\d{4}-?\d{2}-?\d{2}|\d{3,}|v\d+(\.\d+)*|latest)$/,
      '',
    )
  const a = base(requested)
  const b = base(answered)
  if (!a || !b || a === 'auto' || requested.toLowerCase().endsWith(':auto')) return false
  return a !== b
}

/** A provider refusal for a rate limit: HTTP 429 or an error type that says so. */
export function rateLimited(status: unknown, errorType: unknown): boolean {
  if (String(status ?? '') === '429') return true
  return typeof errorType === 'string' && /429|rate.?limit|too.?many/i.test(errorType)
}

/** Where an app names the prompt it used, and its version (Langfuse's names too). */
const PROMPT_KEYS = [
  'octadash.prompt',
  'gen_ai.prompt.name',
  'langfuse.prompt.name',
  'ai.telemetry.metadata.prompt',
  'ai.telemetry.metadata.promptName',
]
const PROMPT_VERSION_KEYS = [
  'octadash.prompt_version',
  'gen_ai.prompt.version',
  'langfuse.prompt.version',
  'ai.telemetry.metadata.promptVersion',
]

/** UTC with milliseconds: ClickHouse reads `ai_calls.timestamp` at that precision. */
const millis = (time: string) => time.slice(0, 23)

export function aiCallsFromSpans(spans: QueuedSpan[]): AiCallRow[] {
  const rows: AiCallRow[] = []
  for (const span of spans) {
    const a = span.attributes
    const model = first(a, ['gen_ai.response.model', 'gen_ai.request.model']) ?? ''
    const operation = a['gen_ai.operation.name'] ?? ''
    if (!model || WRAPPERS.has(operation)) continue
    const tokens = {
      input: num(first(a, ['gen_ai.usage.input_tokens', 'gen_ai.usage.prompt_tokens'])),
      output: num(first(a, ['gen_ai.usage.output_tokens', 'gen_ai.usage.completion_tokens'])),
      cacheRead: num(
        first(a, [
          'gen_ai.usage.cache_read.input_tokens',
          'gen_ai.usage.cache_read_input_tokens',
          'gen_ai.usage.input_tokens.cached',
        ]),
      ),
      cacheWrite: num(
        first(a, [
          'gen_ai.usage.cache_creation.input_tokens',
          'gen_ai.usage.cache_write.input_tokens',
          'gen_ai.usage.cache_creation_input_tokens',
          'gen_ai.usage.input_tokens.cache_write',
        ]),
      ),
    }
    const sent = sentCost(a)
    // An image or a minute of audio may have no tokens: what it cost still counts.
    if (tokens.input + tokens.output === 0 && sent === 0) continue
    const cost = priced(model, tokens, sent)
    const user = first(a, [
      'enduser.id',
      'user.id',
      'octadash.person',
      'ai.telemetry.metadata.userId',
    ])
    const firstChunkMs = num(a['ai.response.msToFirstChunk'])
    const firstTokenS = num(
      first(a, ['gen_ai.response.time_to_first_chunk', 'gen_ai.server.time_to_first_token']),
    )
    rows.push({
      org_id: span.org_id,
      project_id: span.project_id,
      source_id: span.source_id,
      timestamp: millis(span.timestamp),
      // OpenRouter Broadcast names its service `openrouter`.
      origin: span.service === 'openrouter' ? 'openrouter' : 'otel',
      provider:
        known(a['gen_ai.provider.name']) ??
        known(a['gen_ai.system']) ??
        ('provider' in cost ? (cost.provider ?? '') : ''),
      model,
      operation,
      input_tokens: tokens.input,
      output_tokens: tokens.output,
      cache_read_tokens: tokens.cacheRead,
      cache_write_tokens: tokens.cacheWrite,
      cost_micros: cost.cost_micros,
      priced: cost.priced,
      duration_ms: Math.round(span.duration_ns / 1e6),
      is_error: span.status_code === 'error' || a['error.type'] ? 1 : 0,
      trace_id: span.trace_id,
      span_id: span.span_id,
      customer: customerOf(a['octadash.customer']),
      // OpenRouter Broadcast puts its generation id here; an app may too.
      generation_id: idOf(a['gen_ai.response.id']),
      person: user ? personId(span.project_id, user) : '',
      feature: text(first(a, ['octadash.feature', 'ai.telemetry.functionId'])),
      session: text(
        first(a, ['gen_ai.conversation.id', 'session.id', 'ai.telemetry.metadata.sessionId']),
        200,
      ),
      agent: text(a['gen_ai.agent.name']),
      reasoning_tokens: num(
        first(a, [
          'gen_ai.usage.reasoning.output_tokens',
          'gen_ai.usage.reasoning_tokens',
          'gen_ai.usage.output_tokens.reasoning',
          'ai.usage.reasoningTokens',
        ]),
      ),
      first_token_ms: Math.round(firstChunkMs || firstTokenS * 1000),
      modality: modalityOf(operation, a['gen_ai.output.type']),
      rate_limited: rateLimited(a['http.response.status_code'], a['error.type']) ? 1 : 0,
      fallback: isFallback(a['gen_ai.request.model'], a['gen_ai.response.model']) ? 1 : 0,
      prompt: text(first(a, PROMPT_KEYS)),
      prompt_version: text(first(a, PROMPT_VERSION_KEYS)),
    })
  }
  return rows
}

const AI_EVENTS = new Set(['$ai_generation', '$ai_embedding'])

export function aiCallsFromEvents(events: EventRow[]): AiCallRow[] {
  const rows: AiCallRow[] = []
  for (const event of events) {
    if (!AI_EVENTS.has(event.event)) continue
    let p: Record<string, unknown>
    try {
      p = JSON.parse(event.properties) as Record<string, unknown>
    } catch {
      continue
    }
    const model = typeof p.$ai_model === 'string' ? p.$ai_model : ''
    if (!model) continue
    const provider = typeof p.$ai_provider === 'string' ? p.$ai_provider.toLowerCase() : ''
    const cacheRead = num(p.$ai_cache_read_input_tokens)
    const cacheWrite = num(p.$ai_cache_creation_input_tokens)
    // PostHog passes the provider's own count: Anthropic's leaves cached tokens out.
    const input = num(p.$ai_input_tokens) + (provider === 'anthropic' ? cacheRead + cacheWrite : 0)
    const tokens = { input, output: num(p.$ai_output_tokens), cacheRead, cacheWrite }
    const cost = priced(model, tokens, num(p.$ai_total_cost_usd))
    rows.push({
      org_id: event.org_id,
      project_id: event.project_id,
      source_id: event.source_id,
      timestamp: event.timestamp,
      origin: 'posthog',
      provider: provider || ('provider' in cost ? (cost.provider ?? '') : ''),
      model,
      operation: event.event === '$ai_embedding' ? 'embeddings' : 'chat',
      input_tokens: tokens.input,
      output_tokens: tokens.output,
      cache_read_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      cost_micros: cost.cost_micros,
      priced: cost.priced,
      duration_ms: Math.round(num(p.$ai_latency) * 1000),
      is_error: p.$ai_is_error === true || p.$ai_is_error === 'true' ? 1 : 0,
      trace_id: typeof p.$ai_trace_id === 'string' ? p.$ai_trace_id : '',
      span_id: typeof p.$ai_span_id === 'string' ? p.$ai_span_id : '',
      customer: customerOf(p.$customer),
      generation_id: idOf(p.$ai_response_id ?? p.$ai_generation_id),
      // The ingest already turned the distinct id into the person hash.
      person: event.distinct_id,
      feature: text(p.$ai_span_name ?? p.feature),
      session: text(p.$ai_session_id ?? event.session_id, 200),
      agent: text(p.$ai_agent_name),
      reasoning_tokens: num(p.$ai_reasoning_tokens),
      first_token_ms: Math.round(num(p.$ai_time_to_first_token) * 1000),
      modality: event.event === '$ai_embedding' ? 'embedding' : 'text',
      rate_limited: rateLimited(p.$ai_http_status, p.$ai_error) ? 1 : 0,
      fallback: 0,
      prompt: text(p.$ai_prompt_name ?? p.prompt_name),
      prompt_version: text(p.$ai_prompt_version ?? p.prompt_version),
    })
  }
  return rows
}

// Ratings

const GOOD = new Set([
  'good',
  'great',
  'positive',
  'thumbs_up',
  'thumbsup',
  'thumbs-up',
  'up',
  'like',
  'liked',
  'helpful',
  'correct',
  'pass',
  'passed',
  'relevant',
  'yes',
  'true',
  '👍',
])
const BAD = new Set([
  'bad',
  'poor',
  'negative',
  'thumbs_down',
  'thumbsdown',
  'thumbs-down',
  'down',
  'dislike',
  'disliked',
  'unhelpful',
  'not_helpful',
  'incorrect',
  'wrong',
  'fail',
  'failed',
  'not_relevant',
  'irrelevant',
  'no',
  'false',
  '👎',
])

/**
 * Good (1), bad (0) or no verdict (-1), from the label or the score. A label
 * the lists know wins. Scores: 0 to 1 (thumbs as 0 and 1) half or more is
 * good; up to 5 (stars) 4 or more is good and 2 or less bad; up to 10 (NPS
 * style) 9 or more good and 6 or less bad; -1 is a thumbs down. The middle
 * says nothing.
 */
export function ratingVerdict(value: number | null, label: string): 1 | 0 | -1 {
  const word = label.trim().toLowerCase().replace(/\s+/g, '_')
  if (GOOD.has(word)) return 1
  if (BAD.has(word)) return 0
  if (value === null || !Number.isFinite(value)) return -1
  if (value === -1) return 0
  if (value >= 0 && value <= 1) return value >= 0.5 ? 1 : 0
  if (value > 1 && value <= 5) return value >= 4 ? 1 : value <= 2 ? 0 : -1
  if (value > 5 && value <= 10) return value >= 9 ? 1 : value <= 6 ? 0 : -1
  return -1
}

const score = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return typeof value === 'boolean'
    ? value
      ? 1
      : 0
    : Number.isFinite(n) && value !== ''
      ? n
      : null
}

/** A label from a value that is a word ("good"), or a boolean. */
const labelOf = (value: unknown): string =>
  typeof value === 'boolean'
    ? String(value)
    : typeof value === 'string' && score(value) === null
      ? text(value, 50)
      : ''

const RATING_EVENTS = new Set(['$ai_metric', '$ai_feedback', '$ai_rating'])

/**
 * Verdicts on AI answers sent as product events: PostHog's `$ai_metric`
 * (`$ai_metric_name`, `$ai_metric_value`) and `$ai_feedback` (a comment:
 * no verdict, its text stays in the event), and Octadash's `$ai_rating`
 * (`rating` or `score`, `label`, `name`). Each names the answer by
 * `$ai_generation_id` or `$ai_trace_id`; one that names neither is left out.
 */
export function aiRatingsFromEvents(events: EventRow[]): AiRatingRow[] {
  const rows: AiRatingRow[] = []
  for (const event of events) {
    if (!RATING_EVENTS.has(event.event)) continue
    let p: Record<string, unknown>
    try {
      p = JSON.parse(event.properties) as Record<string, unknown>
    } catch {
      continue
    }
    const trace = idOf(p.$ai_trace_id ?? p.trace_id)
    const generation = idOf(p.$ai_generation_id ?? p.$ai_response_id ?? p.generation_id)
    if (!trace && !generation) continue
    const raw =
      event.event === '$ai_metric'
        ? p.$ai_metric_value
        : event.event === '$ai_rating'
          ? (p.rating ?? p.score ?? p.value)
          : undefined
    const value = score(raw)
    const label = text(p.label ?? labelOf(raw), 50)
    rows.push({
      org_id: event.org_id,
      project_id: event.project_id,
      source_id: event.source_id,
      timestamp: event.timestamp,
      origin: event.event === '$ai_rating' ? 'octadash' : 'posthog',
      trace_id: trace,
      generation_id: generation,
      name:
        event.event === '$ai_feedback'
          ? 'feedback'
          : text(event.event === '$ai_metric' ? p.$ai_metric_name : (p.name ?? 'rating'), 50),
      value,
      label,
      verdict: event.event === '$ai_feedback' ? -1 : ratingVerdict(value, label),
      person: event.distinct_id,
    })
  }
  return rows
}

const EVALUATION = 'gen_ai.evaluation.result'

function evaluationRow(
  base: Pick<AiRatingRow, 'org_id' | 'project_id' | 'source_id' | 'timestamp' | 'trace_id'>,
  a: Record<string, unknown>,
  generation: string,
): AiRatingRow | null {
  if (!base.trace_id && !generation) return null
  const value = score(a['gen_ai.evaluation.score.value'])
  const label = text(a['gen_ai.evaluation.score.label'], 50)
  return {
    ...base,
    origin: 'otel',
    generation_id: generation,
    name: text(a['gen_ai.evaluation.name'], 50),
    value,
    label,
    verdict: ratingVerdict(value, label),
    person: '',
  }
}

/** OpenTelemetry `gen_ai.evaluation.result` events sent as log records. */
export function aiRatingsFromLogs(logs: QueuedLog[]): AiRatingRow[] {
  const rows: AiRatingRow[] = []
  for (const log of logs) {
    const a = log.attributes
    if (a['event.name'] !== EVALUATION) continue
    const row = evaluationRow(
      {
        org_id: log.org_id,
        project_id: log.project_id,
        source_id: log.source_id,
        timestamp: millis(log.timestamp),
        trace_id: log.trace_id,
      },
      a,
      idOf(a['gen_ai.response.id']),
    )
    if (row) rows.push(row)
  }
  return rows
}

/** OpenTelemetry `gen_ai.evaluation.result` events on the span of the answer they rate. */
export function aiRatingsFromSpans(spans: QueuedSpan[]): AiRatingRow[] {
  const rows: AiRatingRow[] = []
  for (const span of spans) {
    if (!span.events.includes(EVALUATION)) continue
    let events: { time?: string; name?: string; attributes?: Record<string, unknown> }[]
    try {
      events = JSON.parse(span.events)
    } catch {
      continue
    }
    for (const event of events) {
      if (event.name !== EVALUATION) continue
      const a = event.attributes ?? {}
      const row = evaluationRow(
        {
          org_id: span.org_id,
          project_id: span.project_id,
          source_id: span.source_id,
          timestamp: millis(event.time || span.timestamp),
          trace_id: span.trace_id,
        },
        a,
        idOf(a['gen_ai.response.id'] ?? span.attributes['gen_ai.response.id']),
      )
      if (row) rows.push(row)
    }
  }
  return rows
}
