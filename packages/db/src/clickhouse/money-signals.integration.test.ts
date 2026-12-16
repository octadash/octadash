import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { chargeTraffic, endedSubscriptions } from './money-signals'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000039d1'
const quiet = '00000000-0000-4000-8000-0000000039d2'
const busy = '00000000-0000-4000-8000-0000000039d3'
const connection = '00000000-0000-4000-8000-0000000039d4'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const at = new Date(Math.floor(Date.now() / HOUR) * HOUR)
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')
// A new block every run: the table drops a block it has seen before.
const run = crypto.randomUUID()

describe.skipIf(!chUrl)('money signals (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const view = (project: string, msAgo: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      org_id: org,
      project_id: project,
      timestamp: time(new Date(at.getTime() - msAgo - i * 1000)),
      event: '$pageview',
      distinct_id: `${run}-${project}-${msAgo}-${i}`,
      retention_days: 395,
    }))
  const charge = (project: string, msAgo: number, n: number, status = 'paid') =>
    Array.from({ length: n }, (_, i) => {
      const when = time(new Date(at.getTime() - msAgo - i * 1000))
      return {
        org_id: org,
        project_id: project,
        connection_id: connection,
        gateway: 'stripe',
        id: `${run}-${project}-${msAgo}-${i}-${status}`,
        status,
        amount: 1000,
        refunded: 0,
        fee: null,
        currency: 'USD',
        method: 'card',
        customer: '',
        subscription_id: '',
        at: when,
        failure: '',
        updated_at: when,
      }
    })
  const clean = async () => {
    for (const table of ['events', 'payments', 'subscriptions'])
      await client.command({
        query: `ALTER TABLE ${table} DELETE WHERE org_id = '${org}'`,
        clickhouse_settings: { mutations_sync: '1' },
      })
  }

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await clean()
    const views = []
    const payments = []
    for (let day = 1; day <= 7; day++) {
      // The same 2 hours on each of the days before: 3 charges, 40 views.
      views.push(...view(quiet, day * DAY + HOUR, 40), ...view(busy, day * DAY + HOUR, 10))
      payments.push(...charge(quiet, day * DAY + HOUR, 3), ...charge(busy, day * DAY + HOUR, 1))
    }
    // Now: the quiet product keeps its views and no charge; the busy one charged, and failed.
    views.push(...view(quiet, HOUR, 38), ...view(busy, HOUR, 10))
    payments.push(...charge(busy, HOUR, 2, 'failed'))
    // Outside the span: not counted.
    payments.push(...charge(quiet, 5 * HOUR, 4))
    await client.insert({ table: 'events', format: 'JSONEachRow', values: views })
    await client.insert({ table: 'payments', format: 'JSONEachRow', values: payments })
    const subscription = (id: string, canceledDaysAgo: number | null, extra = {}) => ({
      org_id: org,
      project_id: quiet,
      connection_id: connection,
      gateway: 'stripe',
      id: `${run}-${id}`,
      status: canceledDaysAgo === null ? 'active' : 'canceled',
      mrr: 2900,
      currency: 'USD',
      customer: `customer-${id}`,
      started_at: time(new Date(at.getTime() - 60 * DAY)),
      canceled_at:
        canceledDaysAgo === null ? null : time(new Date(at.getTime() - canceledDaysAgo * DAY)),
      end_reason: 'voluntary',
      updated_at: time(at),
      ...extra,
    })
    await client.insert({
      table: 'subscriptions',
      format: 'JSONEachRow',
      values: [
        subscription('left', 2),
        subscription('active', null),
        subscription('long-ago', 20),
        subscription('card-failed', 3, { end_reason: 'involuntary' }),
      ],
    })
  })
  afterAll(async () => {
    await clean()
    await client.close()
  })

  it('reads charges of any outcome and page views of a span against the same hours before', async () => {
    const rows = (await chargeTraffic(client, at, 2)).filter((r) => r.orgId === org)
    const of = (id: string) => rows.find((r) => r.projectId === id)
    expect(of(quiet)).toEqual({
      orgId: org,
      projectId: quiet,
      charges: 0,
      views: 38,
      chargesBefore: 21,
      viewsBefore: 280,
    })
    expect(of(busy)).toMatchObject({ charges: 2, views: 10, chargesBefore: 7, viewsBefore: 70 })
  })

  it('lists the paid subscriptions the customer ended in the period', async () => {
    const ended = await endedSubscriptions(client, {
      orgId: org,
      projectIds: [quiet, busy],
      from: new Date(at.getTime() - 7 * DAY),
      to: at,
    })
    expect(ended).toEqual([
      {
        projectId: quiet,
        connectionId: connection,
        customer: 'customer-left',
        canceledAt: new Date(at.getTime() - 2 * DAY),
        mrr: 2900,
        currency: 'USD',
      },
    ])
  })
})
