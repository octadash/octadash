import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AiCallRow, aiCallPaths, aiDayCosts, aiModelUse, insertAiCalls } from './ai'
import { createClickHouse } from './client'
import { NO_SOURCE } from './events'
import { migrateClickHouse } from './migrate'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000004a1'
const project = '00000000-0000-4000-8000-0000000004a2'
const twice = '00000000-0000-4000-8000-0000000004a3'
const again = '00000000-0000-4000-8000-0000000004a4'

describe.skipIf(!chUrl)('AI calls (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const call = (model: string, extra: Partial<AiCallRow>): AiCallRow => ({
    org_id: org,
    project_id: project,
    source_id: NO_SOURCE,
    timestamp: '2026-11-20 12:00:00.123',
    origin: 'otel',
    provider: 'openai',
    model,
    operation: 'chat',
    input_tokens: 1000,
    output_tokens: 100,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_micros: 3500,
    priced: 'list',
    duration_ms: 800,
    is_error: 0,
    trace_id: '',
    span_id: '',
    ...extra,
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({ query: `DELETE FROM ai_calls WHERE org_id = '${org}'` })
    await insertAiCalls(
      client,
      [
        call('gpt-4o', {}),
        call('gpt-4o', { is_error: 1, cost_micros: 1500 }),
        call('house-model', { provider: '', cost_micros: 0, priced: 'none' }),
        call('gpt-4o', { timestamp: '2026-10-01 12:00:00.000' }),
        // One generation from OpenRouter Broadcast and from the app, plus one
        // call each way without an id.
        call('gpt-4o', {
          project_id: twice,
          origin: 'openrouter',
          priced: 'sent',
          cost_micros: 5000,
          generation_id: 'gen-1',
        }),
        call('gpt-4o', {
          project_id: twice,
          origin: 'posthog',
          customer: 'cus_1',
          timestamp: '2026-11-20 12:00:01.000',
          generation_id: 'gen-1',
        }),
        call('gpt-4o', { project_id: twice, origin: 'openrouter' }),
        call('gpt-4o', { project_id: twice, origin: 'posthog' }),
        // One generation the app reported twice (a retry from its side), and
        // Broadcast sending the same one twice: each counts once.
        call('gpt-4o', { project_id: again, origin: 'posthog', generation_id: 'gen-2' }),
        call('gpt-4o', {
          project_id: again,
          origin: 'posthog',
          timestamp: '2026-11-20 12:00:02.000',
          generation_id: 'gen-2',
        }),
        call('gpt-4o', {
          project_id: again,
          origin: 'openrouter',
          priced: 'sent',
          cost_micros: 4200,
          generation_id: 'gen-3',
        }),
        call('gpt-4o', {
          project_id: again,
          origin: 'openrouter',
          priced: 'sent',
          cost_micros: 4200,
          generation_id: 'gen-3',
        }),
        // A new token each run: the same block again would be dropped as a repeat.
      ],
      crypto.randomUUID(),
    )
  })
  afterAll(async () => {
    await client.close()
  })

  it('sums calls per product and model, the most expensive first', async () => {
    const rows = await aiModelUse(client, {
      orgId: org,
      projectIds: [project],
      from: new Date('2026-11-01T00:00:00Z'),
      to: new Date('2026-12-01T00:00:00Z'),
    })
    expect(rows).toEqual([
      {
        projectId: project,
        provider: 'openai',
        model: 'gpt-4o',
        calls: 2,
        errors: 1,
        inputTokens: 2000,
        outputTokens: 200,
        cacheReadTokens: 0,
        cost: 0.005,
        unpriced: 0,
      },
      expect.objectContaining({ model: 'house-model', calls: 1, cost: 0, unpriced: 1 }),
    ])
    expect(
      await aiModelUse(client, { orgId: org, projectIds: [], from: new Date(0), to: new Date() }),
    ).toEqual([])
  })

  it('sums the cost per product and day in a time zone', async () => {
    const scope = {
      orgId: org,
      projectIds: [project],
      from: new Date('2026-09-01T00:00:00Z'),
      to: new Date('2026-12-01T00:00:00Z'),
    }
    const rows = await aiDayCosts(client, scope, 'America/Sao_Paulo')
    expect(rows.sort((a, b) => a.day.localeCompare(b.day))).toEqual([
      { projectId: project, day: '2026-10-01', cost: 0.0035 },
      { projectId: project, day: '2026-11-20', cost: 0.005 },
    ])
    expect(await aiDayCosts(client, { ...scope, projectIds: [] }, 'UTC')).toEqual([])
  })

  it('counts a generation that arrived twice once, at the cost OpenRouter billed', async () => {
    const scope = {
      orgId: org,
      projectIds: [twice],
      from: new Date('2026-11-01T00:00:00Z'),
      to: new Date('2026-12-01T00:00:00Z'),
    }
    expect(await aiModelUse(client, scope)).toEqual([
      expect.objectContaining({ model: 'gpt-4o', calls: 3, inputTokens: 3000, cost: 0.012 }),
    ])
    expect(await aiDayCosts(client, scope, 'UTC')).toEqual([
      { projectId: twice, day: '2026-11-20', cost: 0.012 },
    ])
  })

  it('counts a generation that arrived twice the same way once', async () => {
    const scope = {
      orgId: org,
      projectIds: [again],
      from: new Date('2026-11-01T00:00:00Z'),
      to: new Date('2026-12-01T00:00:00Z'),
    }
    expect(await aiModelUse(client, scope)).toEqual([
      expect.objectContaining({ model: 'gpt-4o', calls: 2, inputTokens: 2000, cost: 0.0077 }),
    ])
    expect(await aiDayCosts(client, scope, 'UTC')).toEqual([
      { projectId: again, day: '2026-11-20', cost: 0.0077 },
    ])
  })

  it('names products that receive calls both ways', async () => {
    const scope = {
      orgId: org,
      projectIds: [project, twice],
      from: new Date('2026-11-01T00:00:00Z'),
      to: new Date('2026-12-01T00:00:00Z'),
    }
    expect(await aiCallPaths(client, scope)).toEqual([
      { projectId: twice, broadcast: 2, app: 2, withoutId: 2 },
    ])
  })
})
