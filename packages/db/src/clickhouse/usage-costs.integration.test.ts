import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AiCallRow, insertAiCalls } from './ai'
import { createClickHouse } from './client'
import { NO_SOURCE } from './events'
import { migrateClickHouse } from './migrate'
import {
  customerCostDays,
  insertUsageCosts,
  type UsageCostRow,
  usageCostDays,
  usageCostItems,
  usageDayItems,
} from './usage-costs'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000005a1'
const project = '00000000-0000-4000-8000-0000000005a2'

describe.skipIf(!chUrl)('usage costs (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const cost = (extra: Partial<UsageCostRow>): UsageCostRow => ({
    org_id: org,
    project_id: project,
    source_id: NO_SOURCE,
    timestamp: '2026-11-20 12:00:00.000',
    provider: 'Google Maps',
    item: 'Dynamic Maps',
    quantity: 1,
    unit: 'map load',
    amount_micros: 7000,
    currency: 'USD',
    customer: 'cus_1',
    tags: {},
    event_uuid: crypto.randomUUID(),
    ...extra,
  })
  const call: AiCallRow = {
    org_id: org,
    project_id: project,
    source_id: NO_SOURCE,
    timestamp: '2026-11-20 13:00:00.000',
    origin: 'posthog',
    provider: 'openai',
    model: 'gpt-4o',
    operation: 'chat',
    input_tokens: 10,
    output_tokens: 10,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_micros: 123,
    priced: 'sent',
    duration_ms: 1,
    is_error: 0,
    trace_id: '',
    span_id: '',
    customer: 'cus_1',
  }
  const scope = {
    orgId: org,
    projectIds: [project],
    from: new Date('2026-11-01T00:00:00Z'),
    to: new Date('2026-12-01T00:00:00Z'),
  }

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({ query: `DELETE FROM usage_costs WHERE org_id = '${org}'` })
    await client.command({ query: `DELETE FROM ai_calls WHERE org_id = '${org}'` })
    await insertUsageCosts(
      client,
      [
        cost({}),
        cost({ quantity: 2, amount_micros: 14000 }),
        cost({
          provider: 'Resend',
          item: '',
          unit: '',
          amount_micros: 39_000_000,
          currency: 'BRL',
          customer: '',
        }),
        cost({ timestamp: '2026-10-01 12:00:00.000' }),
        cost({ item: 'Geocoding', quantity: 5, amount_micros: 0, priced: 0, customer: 'cus_2' }),
      ],
      crypto.randomUUID(),
    )
    await insertAiCalls(client, [call], crypto.randomUUID())
  })
  afterAll(async () => {
    await client.close()
  })

  it('sums usage per product, provider and item, exact to the millionth', async () => {
    expect(await usageCostItems(client, scope)).toEqual([
      expect.objectContaining({ provider: 'Resend', currency: 'BRL', events: 1, amount: 39 }),
      {
        projectId: project,
        provider: 'Google Maps',
        item: 'Dynamic Maps',
        unit: 'map load',
        currency: 'USD',
        events: 2,
        quantity: 3,
        unpriced: 0,
        amount: 0.021,
      },
      expect.objectContaining({
        item: 'Geocoding',
        events: 1,
        quantity: 5,
        unpriced: 5,
        amount: 0,
      }),
    ])
  })

  it('gives each day its cost per provider and currency, in the time zone', async () => {
    const days = await usageCostDays(client, scope, 'America/Sao_Paulo')
    expect(days).toContainEqual({
      projectId: project,
      day: '2026-11-20',
      provider: 'Google Maps',
      currency: 'USD',
      amount: 0.021,
    })
    expect(days).toHaveLength(2)
  })

  it('splits each day by item into units with an amount and units without one', async () => {
    const rows = await usageDayItems(client, scope, 'UTC')
    expect(rows).toContainEqual({
      projectId: project,
      day: '2026-11-20',
      provider: 'Google Maps',
      item: 'Geocoding',
      currency: 'USD',
      quantity: 0,
      amount: 0,
      unpriced: 5,
    })
    expect(rows).toContainEqual(
      expect.objectContaining({ item: 'Dynamic Maps', quantity: 3, amount: 0.021, unpriced: 0 }),
    )
  })

  it('adds usage and model calls per customer', async () => {
    const rows = await customerCostDays(client, scope, 'UTC')
    const day = { projectId: project, day: '2026-11-20', currency: 'USD' }
    expect(rows).toHaveLength(3)
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          ...day,
          customer: 'cus_1',
          provider: 'Google Maps',
          item: 'Dynamic Maps',
          amount: 0.021,
          unpriced: 0,
        },
        { ...day, customer: 'cus_1', provider: '', item: '', amount: 0.000123, unpriced: 0 },
        {
          ...day,
          customer: 'cus_2',
          provider: 'Google Maps',
          item: 'Geocoding',
          amount: 0,
          unpriced: 5,
        },
      ]),
    )
  })
})
