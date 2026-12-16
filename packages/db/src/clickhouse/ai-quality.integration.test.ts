import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { insertAiCalls, insertAiRatings } from './ai'
import { aiLoops, aiPromptVersions, LOOP_MODEL_CALLS, longestRun } from './ai-detail'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000009e1'
const project = '00000000-0000-4000-8000-0000000009e2'
const source = '00000000-0000-4000-8000-0000000009e3'
const now = new Date()
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')
const ago = (seconds: number) => time(new Date(now.getTime() - seconds * 1000))
const scope = {
  orgId: org,
  projectIds: [project],
  from: new Date(now.getTime() - 3_600_000),
  to: now,
}

it('finds the longest run of the same value', () => {
  expect(longestRun(['a', 'b', 'b', 'b', 'a', 'a'])).toEqual({ value: 'b', times: 3 })
  expect(longestRun([])).toEqual({ value: '', times: 0 })
})

describe.skipIf(!chUrl)('prompt versions, ratings and loops (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const call = (over: Record<string, unknown>) => ({
    org_id: org,
    project_id: project,
    source_id: source,
    timestamp: ago(60),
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
    trace_id: '',
    span_id: 's',
    feature: 'summarize',
    prompt: 'summary',
    ...over,
  })
  const rating = (over: Record<string, unknown>) => ({
    org_id: org,
    project_id: project,
    source_id: source,
    timestamp: ago(30),
    origin: 'octadash',
    trace_id: '',
    generation_id: '',
    name: 'rating',
    value: null,
    label: '',
    verdict: -1,
    person: '',
    ...over,
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    for (const table of ['ai_calls', 'ai_ratings', 'spans']) {
      await client.command({
        query: `ALTER TABLE ${table} DELETE WHERE org_id = '${org}'`,
        clickhouse_settings: { mutations_sync: '1' },
      })
    }
    await insertAiCalls(client, [
      call({ prompt_version: 'v1', generation_id: 'g1', timestamp: ago(3000) }),
      call({ prompt_version: 'v1', generation_id: 'g2', timestamp: ago(2900), is_error: 1 }),
      call({ prompt_version: 'v2', generation_id: 'g3', cost_micros: 3000 }),
      call({ prompt_version: 'v2', trace_id: 'conv', timestamp: ago(50) }),
      ...Array.from({ length: LOOP_MODEL_CALLS }, (_, i) =>
        call({ feature: 'agent', prompt: '', trace_id: 'many', timestamp: ago(500 - i) }),
      ),
    ])
    await insertAiRatings(client, [
      rating({ generation_id: 'g1', verdict: 1, value: 1 }),
      rating({ generation_id: 'g2', verdict: 0, value: 0 }),
      rating({ generation_id: 'g3', verdict: 0, label: 'bad' }),
      // By trace: goes to the trace's last call (v2).
      rating({ trace_id: 'conv', verdict: 0 }),
      rating({ trace_id: 'conv', verdict: -1, name: 'feedback' }),
    ])
    const span = (i: number, tool: string) => ({
      org_id: org,
      project_id: project,
      source_id: source,
      timestamp: ago(400 - i),
      duration_ns: 1_000_000,
      trace_id: 'loop',
      span_id: crypto.randomUUID(),
      parent_span_id: '',
      trace_state: '',
      name: `execute_tool ${tool}`,
      kind: 'internal',
      service: 'api',
      scope: '',
      scope_version: '',
      status_code: 'unset',
      status_message: '',
      attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': tool },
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
        span(0, 'plan'),
        ...Array.from({ length: 12 }, (_, i) => span(i + 1, 'search')),
        span(20, 'answer'),
      ],
    })
  })
  afterAll(async () => {
    for (const table of ['ai_calls', 'ai_ratings', 'spans']) {
      await client.command({ query: `ALTER TABLE ${table} DELETE WHERE org_id = '${org}'` })
    }
    await client.close()
  })

  it('compares prompt versions with the ratings of their answers', async () => {
    const rows = await aiPromptVersions(client, scope)
    const v1 = rows.find((r) => r.version === 'v1')
    const v2 = rows.find((r) => r.version === 'v2')
    expect(v1).toMatchObject({
      prompt: 'summary',
      calls: 2,
      errors: 1,
      good: 1,
      bad: 1,
      unrated: 0,
    })
    expect(v2).toMatchObject({ calls: 2, cost: 0.004, good: 0, bad: 2, unrated: 1 })
    // The newest version first.
    expect(rows.findIndex((r) => r.version === 'v2')).toBeLessThan(
      rows.findIndex((r) => r.version === 'v1'),
    )
  })

  it('finds a tool called again and again and a trace with many model calls', async () => {
    const loops = await aiLoops(client, scope)
    expect(loops.map((l) => [l.kind, l.traceId, l.name, l.times])).toEqual([
      ['calls', 'many', 'agent', LOOP_MODEL_CALLS],
      ['tool', 'loop', 'search', 12],
    ])
    expect(loops[0]?.cost).toBeCloseTo(LOOP_MODEL_CALLS * 0.001, 6)
  })
})
