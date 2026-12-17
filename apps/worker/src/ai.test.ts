import type { EventRow, QueuedLog, QueuedSpan } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import {
  aiCallsFromEvents,
  aiCallsFromSpans,
  aiRatingsFromEvents,
  aiRatingsFromLogs,
  aiRatingsFromSpans,
  isFallback,
  modalityOf,
  rateLimited,
  ratingVerdict,
} from './ai'

const ids = {
  org_id: '00000000-0000-4000-8000-000000000001',
  project_id: '00000000-0000-4000-8000-000000000002',
  source_id: '00000000-0000-4000-8000-000000000003',
}

const span = (attributes: Record<string, string>, extra: Partial<QueuedSpan> = {}): QueuedSpan => ({
  ...ids,
  timestamp: '2026-11-28 12:00:00.123456789',
  duration_ns: 1_500_000_000,
  trace_id: 't1',
  span_id: 's1',
  parent_span_id: '',
  trace_state: '',
  name: 'chat gpt-4o',
  kind: 'client',
  service: 'api',
  scope: '',
  scope_version: '',
  status_code: 'unset',
  status_message: '',
  attributes,
  resource: {},
  events: '[]',
  links: '[]',
  dropped: 0,
  masked: 0,
  ...extra,
})

describe('aiCallsFromSpans', () => {
  it('reads a gen_ai span and prices it from the list', () => {
    const [call] = aiCallsFromSpans([
      span({
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': 'openai',
        'gen_ai.request.model': 'gpt-4o',
        'gen_ai.response.model': 'gpt-4o-2024-08-06',
        'gen_ai.usage.input_tokens': '1000',
        'gen_ai.usage.output_tokens': '100',
      }),
    ])
    expect(call).toMatchObject({
      origin: 'otel',
      provider: 'openai',
      model: 'gpt-4o-2024-08-06',
      operation: 'chat',
      input_tokens: 1000,
      output_tokens: 100,
      priced: 'list',
      duration_ms: 1500,
      timestamp: '2026-11-28 12:00:00.123',
      is_error: 0,
    })
    expect(call?.cost_micros).toBeGreaterThan(0)
  })

  it('reads the older names and the provider from the list', () => {
    const [call] = aiCallsFromSpans([
      span({
        'gen_ai.request.model': 'claude-sonnet-4-5',
        'gen_ai.usage.prompt_tokens': '10',
        'gen_ai.usage.completion_tokens': '5',
      }),
    ])
    expect(call).toMatchObject({ provider: 'anthropic', input_tokens: 10, output_tokens: 5 })
  })

  it('skips spans that make no call or wrap others', () => {
    expect(
      aiCallsFromSpans([
        span({ 'http.method': 'GET' }),
        span({ 'gen_ai.request.model': 'gpt-4o' }),
        span({
          'gen_ai.operation.name': 'invoke_agent',
          'gen_ai.request.model': 'gpt-4o',
          'gen_ai.usage.input_tokens': '1000',
        }),
      ]),
    ).toEqual([])
  })

  it('keeps tokens of an unlisted model without a cost', () => {
    const [call] = aiCallsFromSpans([
      span(
        { 'gen_ai.request.model': 'house-model-7b', 'gen_ai.usage.input_tokens': '50' },
        { status_code: 'error' },
      ),
    ])
    expect(call).toMatchObject({ priced: 'none', cost_micros: 0, input_tokens: 50, is_error: 1 })
  })

  it('reads an OpenRouter Broadcast generation with the cost OpenRouter billed', () => {
    const generation = span(
      {
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': 'unknown',
        'gen_ai.system': 'anthropic',
        'gen_ai.request.model': 'anthropic/claude-sonnet-4.5',
        'gen_ai.usage.input_tokens': '2000',
        'gen_ai.usage.output_tokens': '300',
        'gen_ai.usage.input_tokens.cached': '1500',
        'gen_ai.usage.input_tokens.cache_write': '200',
        'gen_ai.usage.total_cost': '0.012345',
        'gen_ai.response.id': 'gen-1764600000-abc',
        'trace.metadata.openrouter.api_key_name': 'Pagebird',
      },
      { service: 'openrouter', name: 'LLM Generation' },
    )
    // A provider attempt carries no totals: it is not a call.
    const attempt = span(
      { 'gen_ai.request.model': 'anthropic/claude-sonnet-4.5', 'gen_ai.system': 'anthropic' },
      { service: 'openrouter', name: 'provider attempt 1: Anthropic', span_id: 's2' },
    )
    const calls = aiCallsFromSpans([generation, attempt])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      origin: 'openrouter',
      provider: 'anthropic',
      model: 'anthropic/claude-sonnet-4.5',
      input_tokens: 2000,
      output_tokens: 300,
      cache_read_tokens: 1500,
      cache_write_tokens: 200,
      cost_micros: 12_345,
      priced: 'sent',
      generation_id: 'gen-1764600000-abc',
    })
  })

  it('prices a BYOK request from the list: OpenRouter billed only its fee', () => {
    const [call] = aiCallsFromSpans([
      span(
        {
          'gen_ai.request.model': 'gpt-4o',
          'gen_ai.usage.input_tokens': '1000',
          'gen_ai.usage.output_tokens': '100',
          'gen_ai.usage.total_cost': '0.00001',
          'span.metadata.openrouter_cost_allocation.is_byok': 'true',
        },
        { service: 'openrouter' },
      ),
    ])
    expect(call?.priced).toBe('list')
    expect(call?.cost_micros).toBeGreaterThan(10)
  })
})

const event = (name: string, properties: Record<string, unknown>): EventRow => ({
  ...ids,
  uuid: '00000000-0000-4000-8000-000000000009',
  timestamp: '2026-11-28 12:00:00.000',
  received_at: '2026-11-28 12:00:00.000',
  event: name,
  distinct_id: '',
  session_id: '',
  properties: JSON.stringify(properties),
})

describe('aiCallsFromEvents', () => {
  it('takes the cost the app sent', () => {
    const [call] = aiCallsFromEvents([
      event('$ai_generation', {
        $ai_model: 'gpt-4o-mini',
        $ai_provider: 'openai',
        $ai_input_tokens: 200,
        $ai_output_tokens: 20,
        $ai_total_cost_usd: 0.0123,
        $ai_latency: 0.8,
        $customer: 'acct-7',
        $ai_response_id: 'gen-1764600000-abc',
      }),
      event('signed_up', {}),
    ])
    expect(call).toMatchObject({
      customer: 'acct-7',
      generation_id: 'gen-1764600000-abc',
      origin: 'posthog',
      cost_micros: 12_300,
      priced: 'sent',
      duration_ms: 800,
      operation: 'chat',
    })
  })

  it('takes $ai_generation_id as the generation id when no response id came', () => {
    const [call] = aiCallsFromEvents([
      event('$ai_generation', { $ai_model: 'gpt-4o', $ai_generation_id: 'gen-2' }),
    ])
    expect(call?.generation_id).toBe('gen-2')
    const [none] = aiCallsFromEvents([event('$ai_generation', { $ai_model: 'gpt-4o' })])
    expect(none?.generation_id).toBe('')
  })

  it('adds Anthropic cached tokens to the input, as PostHog leaves them out', () => {
    const [call] = aiCallsFromEvents([
      event('$ai_generation', {
        $ai_model: 'claude-sonnet-4-5',
        $ai_provider: 'anthropic',
        $ai_input_tokens: 100,
        $ai_output_tokens: 10,
        $ai_cache_read_input_tokens: 900,
      }),
    ])
    expect(call).toMatchObject({ input_tokens: 1000, cache_read_tokens: 900, priced: 'list' })
    // 100 × 3 + 900 × 0.3 + 10 × 15 millionths.
    expect(call?.cost_micros).toBe(300 + 270 + 150)
  })
})

describe('what a model call was for and how it went', () => {
  it('reads person, feature, session, agent, reasoning, first token, rate limit and fallback from a span', () => {
    const [call] = aiCallsFromSpans([
      span({
        'gen_ai.operation.name': 'chat',
        'gen_ai.request.model': 'gpt-4o',
        'gen_ai.response.model': 'gpt-4o-mini',
        'gen_ai.usage.input_tokens': '100',
        'gen_ai.usage.output_tokens': '50',
        'gen_ai.usage.reasoning.output_tokens': '20',
        'gen_ai.conversation.id': 'conv-1',
        'gen_ai.agent.name': 'Support agent',
        'ai.telemetry.functionId': 'summarize',
        'ai.response.msToFirstChunk': '320',
        'enduser.id': 'person-1',
        'error.type': 'RateLimitError',
      }),
    ])
    expect(call).toMatchObject({
      feature: 'summarize',
      session: 'conv-1',
      agent: 'Support agent',
      reasoning_tokens: 20,
      first_token_ms: 320,
      modality: 'text',
      rate_limited: 1,
      fallback: 1,
    })
    expect(call?.person).toMatch(/^[0-9a-f]{32}$/)
  })

  it('keeps an image call with no tokens when the app sent its cost', () => {
    const [call] = aiCallsFromSpans([
      span({
        'gen_ai.operation.name': 'generate_image',
        'gen_ai.request.model': 'gpt-image-1',
        'gen_ai.usage.cost': '0.04',
      }),
    ])
    expect(call).toMatchObject({ modality: 'image', cost_micros: 40_000, priced: 'sent' })
  })

  it('reads the PostHog properties of a generation', () => {
    const [call] = aiCallsFromEvents([
      {
        ...ids,
        uuid: '00000000-0000-4000-8000-000000000009',
        timestamp: '2026-11-28 12:00:00.000',
        received_at: '2026-11-28 12:00:00.000',
        event: '$ai_generation',
        distinct_id: 'hashed-person',
        session_id: 'web-session',
        properties: JSON.stringify({
          $ai_model: 'gpt-4o',
          $ai_input_tokens: 10,
          $ai_output_tokens: 5,
          $ai_span_name: 'reply',
          $ai_session_id: 'chat-7',
          $ai_time_to_first_token: 0.25,
          $ai_reasoning_tokens: 3,
          $ai_http_status: 429,
        }),
      } as EventRow,
    ])
    expect(call).toMatchObject({
      person: 'hashed-person',
      feature: 'reply',
      session: 'chat-7',
      first_token_ms: 250,
      reasoning_tokens: 3,
      rate_limited: 1,
      modality: 'text',
    })
  })

  it('tells a fallback from a dated version or an automatic pick', () => {
    expect(isFallback('gpt-4o', 'gpt-4o-2024-08-06')).toBe(false)
    expect(isFallback('claude-sonnet-4', 'claude-sonnet-4-20250514')).toBe(false)
    expect(isFallback('gpt-4o', 'gpt-4o-mini')).toBe(true)
    expect(isFallback('openrouter/auto', 'anthropic/claude-sonnet-4')).toBe(false)
    expect(isFallback('openai/gpt-4o', 'anthropic/claude-sonnet-4')).toBe(true)
    expect(modalityOf('text_to_speech')).toBe('audio')
    expect(modalityOf('embeddings')).toBe('embedding')
    expect(rateLimited('200', 'TimeoutError')).toBe(false)
  })
})

describe('prompt versions and ratings', () => {
  it('reads the prompt and its version from a span and from a PostHog event', () => {
    const [fromSpan] = aiCallsFromSpans([
      span({
        'gen_ai.operation.name': 'chat',
        'gen_ai.request.model': 'gpt-4o',
        'gen_ai.usage.input_tokens': '100',
        'gen_ai.usage.output_tokens': '10',
        'langfuse.prompt.name': 'summary',
        'octadash.prompt_version': 'v3',
      }),
    ])
    expect(fromSpan).toMatchObject({ prompt: 'summary', prompt_version: 'v3' })
    const [fromEvent] = aiCallsFromEvents([
      event('$ai_generation', {
        $ai_model: 'gpt-4o-mini',
        $ai_input_tokens: 10,
        $ai_output_tokens: 2,
        $ai_prompt_name: 'reply',
        $ai_prompt_version: 7,
      }),
    ])
    expect(fromEvent).toMatchObject({ prompt: 'reply', prompt_version: '7' })
  })

  it('turns labels and scores into a verdict, and the middle into none', () => {
    expect(ratingVerdict(null, 'thumbs_up')).toBe(1)
    expect(ratingVerdict(null, 'Not relevant')).toBe(0)
    expect(ratingVerdict(1, '')).toBe(1)
    expect(ratingVerdict(0, '')).toBe(0)
    expect(ratingVerdict(-1, '')).toBe(0)
    expect(ratingVerdict(5, '')).toBe(1)
    expect(ratingVerdict(3, '')).toBe(-1)
    expect(ratingVerdict(2, '')).toBe(0)
    expect(ratingVerdict(10, '')).toBe(1)
    expect(ratingVerdict(8, '')).toBe(-1)
    expect(ratingVerdict(42, '')).toBe(-1)
    expect(ratingVerdict(null, 'meh')).toBe(-1)
  })

  it('reads PostHog metrics and feedback and the Octadash rating, and leaves out what names no answer', () => {
    const rows = aiRatingsFromEvents([
      event('$ai_metric', {
        $ai_trace_id: 'tr-1',
        $ai_metric_name: 'quality',
        $ai_metric_value: 'bad',
      }),
      event('$ai_feedback', { $ai_trace_id: 'tr-1', $ai_feedback_text: 'wrong answer' }),
      event('$ai_rating', { $ai_generation_id: 'gen-1', rating: 1 }),
      event('$ai_rating', { rating: 0 }),
      event('$ai_generation', { $ai_model: 'gpt-4o' }),
    ])
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({
      origin: 'posthog',
      name: 'quality',
      label: 'bad',
      verdict: 0,
      trace_id: 'tr-1',
    })
    // A comment has no verdict, and its text is not kept here.
    expect(rows[1]).toMatchObject({ name: 'feedback', verdict: -1, label: '', value: null })
    expect(JSON.stringify(rows[1])).not.toContain('wrong answer')
    expect(rows[2]).toMatchObject({
      origin: 'octadash',
      generation_id: 'gen-1',
      value: 1,
      verdict: 1,
    })
  })

  it('reads gen_ai.evaluation.result from logs and from span events', () => {
    const log = {
      ...ids,
      timestamp: '2026-11-28 12:00:01.123456789',
      observed_at: '2026-11-28 12:00:01.123456789',
      severity_number: 9,
      level: 'info',
      service: 'api',
      body: '',
      trace_id: 'tr-2',
      span_id: '',
      scope: '',
      attributes: {
        'event.name': 'gen_ai.evaluation.result',
        'gen_ai.evaluation.name': 'Relevance',
        'gen_ai.evaluation.score.label': 'not_relevant',
        'gen_ai.response.id': 'chatcmpl-9',
      },
      resource: {},
      masked: 0,
    } as QueuedLog
    expect(aiRatingsFromLogs([log, { ...log, attributes: {} }])).toEqual([
      expect.objectContaining({
        origin: 'otel',
        name: 'Relevance',
        generation_id: 'chatcmpl-9',
        verdict: 0,
        timestamp: '2026-11-28 12:00:01.123',
      }),
    ])
    const rated = span(
      { 'gen_ai.response.id': 'chatcmpl-10' },
      {
        events: JSON.stringify([
          {
            time: '',
            name: 'gen_ai.evaluation.result',
            attributes: { 'gen_ai.evaluation.score.value': 4.5 },
          },
          { time: '', name: 'exception', attributes: {} },
        ]),
      },
    )
    expect(aiRatingsFromSpans([rated])).toEqual([
      expect.objectContaining({
        generation_id: 'chatcmpl-10',
        value: 4.5,
        verdict: 1,
        trace_id: 't1',
      }),
    ])
  })
})
