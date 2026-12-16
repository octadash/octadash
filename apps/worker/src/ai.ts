import { personId } from '@octadash/core'
import type { AiCallRow, EventRow, QueuedSpan } from '@octadash/db'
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
    })
  }
  return rows
}
