import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { insertAiCalls } from './ai'
import { aiByGroup, aiPerformance, aiTools } from './ai-detail'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000009f1'
const project = '00000000-0000-4000-8000-0000000009f2'
const source = '00000000-0000-4000-8000-0000000009f3'
const now = new Date()
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')
const scope = {
  orgId: org,
  projectIds: [project],
  from: new Date(now.getTime() - 3_600_000),
  to: now,
}

describe.skipIf(!chUrl)('AI calls taken apart (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const call = (over: Record<string, unknown>) => ({
    org_id: org,
    project_id: project,
    source_id: source,
    timestamp: time(new Date(now.getTime() - 60_000)),
    origin: 'otel',
    provider: 'openai',
    model: 'gpt-4o',
    operation: 'chat',
    input_tokens: 100,
    output_tokens: 50,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_micros: 1000,
    priced: 'list' as const,
    duration_ms: 1000,
    is_error: 0,
    trace_id: 't',
    span_id: 's',
    ...over,
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    for (const table of ['ai_calls', 'spans']) {
      await client.command({
        query: `ALTER TABLE ${table} DELETE WHERE org_id = '${org}'`,
        clickhouse_settings: { mutations_sync: '1' },
      })
    }
    await insertAiCalls(client, [
      call({ person: 'p1', feature: 'summarize', first_token_ms: 200, cache_read_tokens: 40 }),
      call({ person: 'p1', feature: 'summarize', cost_micros: 3000, reasoning_tokens: 10 }),
      call({ person: 'p2', feature: 'reply', rate_limited: 1, is_error: 1 }),
      // The same generation twice (Broadcast and the app): counts once.
      call({ person: 'p2', feature: 'reply', generation_id: 'gen-1', fallback: 1 }),
      call({ origin: 'openrouter', generation_id: 'gen-1', priced: 'sent', cost_micros: 500 }),
    ])
    const span = (name: string, attributes: Record<string, string>, status = 'unset') => ({
      org_id: org,
      project_id: project,
      source_id: source,
      timestamp: time(new Date(now.getTime() - 60_000)),
      duration_ns: 50_000_000,
      trace_id: 't',
      span_id: crypto.randomUUID(),
      parent_span_id: '',
      trace_state: '',
      name,
      kind: 'internal',
      service: 'api',
      scope: '',
      scope_version: '',
      status_code: status,
      status_message: '',
      attributes,
      resource: {},
      events: '[]',
      links: '[]',
      dropped: 0,
      masked: 0,
      retention_days: 30,
    })
    await client.insert({
      table: 'spans',
      format: 'JSONEachRow',
      values: [
        span('execute_tool search', {
          'gen_ai.operation.name': 'execute_tool',
          'gen_ai.tool.name': 'search',
        }),
        span(
          'execute_tool search',
          { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'search' },
          'error',
        ),
        span('tools/call', { 'mcp.method.name': 'tools/call', 'gen_ai.tool.name': 'create_issue' }),
        span('GET /', {}),
      ],
    })
  })
  afterAll(async () => {
    for (const table of ['ai_calls', 'spans']) {
      await client.command({ query: `ALTER TABLE ${table} DELETE WHERE org_id = '${org}'` })
    }
    await client.close()
  })

  it('splits the cost per person and per feature, counting a generation once', async () => {
    const people = await aiByGroup(client, scope, 'person')
    expect(people.map((r) => [r.key, r.calls, r.cost])).toEqual([
      ['p1', 2, 0.004],
      ['p2', 2, 0.0015],
    ])
    const features = await aiByGroup(client, scope, 'feature')
    expect(features.map((r) => r.key)).toEqual(['summarize', 'reply'])
  })

  it('tells latency, first token, cache, reasoning, rate limits and fallbacks per model', async () => {
    const [row] = await aiPerformance(client, scope)
    expect(row).toMatchObject({
      model: 'gpt-4o',
      calls: 4,
      latencyP50: 1000,
      firstTokenP50: 200,
      cacheReadTokens: 40,
      reasoningTokens: 10,
      rateLimited: 1,
      fallbacks: 1,
      errors: 1,
    })
    expect(row?.tokensPerSecond).toBeCloseTo(50, 0)
  })

  it('counts the tools agents called, apart from other spans', async () => {
    const tools = await aiTools(client, scope)
    expect(tools.map((t) => [t.tool, t.kind, t.calls, t.errors])).toEqual([
      ['search', 'function', 2, 1],
      ['create_issue', 'mcp', 1, 0],
    ])
  })
})
