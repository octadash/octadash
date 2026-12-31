import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { type StorablePayment, type StorableSubscription, storeMoney } from './money'
import { cancellationReasons, mrrBreakdown, revenueBreakdown } from './money-breakdown'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000053a1'
const project = '00000000-0000-4000-8000-0000000053a2'
const stripe = {
  orgId: org,
  connectionId: '00000000-0000-4000-8000-0000000053a3',
  gateway: 'stripe',
}
const revenuecat = {
  orgId: org,
  connectionId: '00000000-0000-4000-8000-0000000053a4',
  gateway: 'revenuecat',
}

const payment = (extra: Partial<StorablePayment> & { id: string }): StorablePayment => ({
  status: 'paid',
  amount: 1000,
  refunded: 0,
  fee: null,
  currency: 'BRL',
  method: 'card',
  customer: 'cus_1',
  subscriptionId: '',
  at: new Date('2026-11-10T12:00:00Z'),
  failure: '',
  products: [],
  tag: '',
  ...extra,
})

const subscription = (
  extra: Partial<StorableSubscription> & { id: string },
): StorableSubscription => ({
  status: 'active',
  mrr: 1000,
  currency: 'BRL',
  customer: 'cus_1',
  startedAt: new Date('2026-10-01T12:00:00Z'),
  canceledAt: null,
  products: [],
  tag: '',
  ...extra,
})

describe.skipIf(!chUrl)('money breakdown (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const scope = {
    orgId: org,
    projectIds: [project],
    from: new Date('2026-11-01T00:00:00Z'),
    to: new Date('2026-12-01T00:00:00Z'),
  }
  const store = (
    connection: typeof stripe,
    items: { payments?: StorablePayment[]; subscriptions?: StorableSubscription[] },
  ) =>
    storeMoney(client, connection, () => project, {
      payments: items.payments ?? [],
      subscriptions: items.subscriptions ?? [],
    })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    for (const table of ['payments', 'subscriptions', 'subscription_versions'])
      await client.command({ query: `DELETE FROM ${table} WHERE org_id = '${org}'` })
    await store(stripe, {
      subscriptions: [
        subscription({ id: 'sub_pro', products: ['prod_pro'] }),
        subscription({ id: 'sub_basic', customer: 'cus_2', mrr: 500, products: ['prod_basic'] }),
        // Ended in the period: the customer said why.
        subscription({
          id: 'sub_gone',
          customer: 'cus_3',
          status: 'canceled',
          canceledAt: new Date('2026-11-20T00:00:00Z'),
          endReason: 'voluntary',
          cancelReason: 'too_expensive',
          products: ['prod_pro'],
        }),
        // Ended after a refused charge, the gateway did not say.
        subscription({
          id: 'sub_failed',
          customer: 'cus_4',
          status: 'canceled',
          canceledAt: new Date('2026-11-25T00:00:00Z'),
          products: ['prod_basic'],
        }),
        // A trial that never paid: not a cancellation.
        subscription({
          id: 'sub_trial',
          customer: 'cus_5',
          status: 'canceled',
          canceledAt: new Date('2026-11-15T00:00:00Z'),
          trialEnd: new Date('2026-11-15T00:00:00Z'),
          products: ['prod_pro'],
        }),
      ],
      payments: [
        // A renewal: the plan comes from the charge's own products.
        payment({ id: 'ch_1', subscriptionId: 'sub_pro', products: ['prod_pro'], country: 'BR' }),
        // No product on the charge: it takes its subscription's plan.
        payment({ id: 'ch_2', subscriptionId: 'sub_basic', customer: 'cus_2', amount: 500 }),
        // No country: the customer's last known.
        payment({ id: 'ch_3', products: ['prod_pro'], at: new Date('2026-11-20T12:00:00Z') }),
        payment({
          id: 'ch_refund',
          customer: 'cus_2',
          amount: 500,
          refunded: 200,
          country: 'PT',
          products: ['prod_basic'],
        }),
        payment({
          id: 'ch_fail',
          status: 'failed',
          customer: 'cus_4',
          subscriptionId: 'sub_failed',
          at: new Date('2026-11-20T00:00:00Z'),
        }),
        // Before the period: not counted.
        payment({ id: 'ch_old', at: new Date('2026-10-10T12:00:00Z'), country: 'US' }),
      ],
    })
    await store(revenuecat, {
      subscriptions: [
        subscription({
          id: 'rc_1',
          customer: 'app_user',
          mrr: 2000,
          products: ['pro_monthly'],
          store: 'app_store',
        }),
      ],
      payments: [
        payment({
          id: 'rc_tx',
          customer: 'app_user',
          amount: 2000,
          method: 'app_store',
          subscriptionId: 'rc_1',
          products: ['pro_monthly'],
          country: 'us',
        }),
      ],
    })
  })

  afterAll(async () => {
    await client?.close()
  })

  it('splits revenue by plan, taking the subscription plan when the charge has none', async () => {
    const { days, customers } = await revenueBreakdown(client, scope, 'UTC', 'plan')
    const sum = (key: string) =>
      days.filter((d) => d.key === key).reduce((s, d) => s + d.paid - d.refunded, 0)
    expect(sum('prod_pro')).toBe(2000)
    expect(sum('prod_basic')).toBe(800)
    expect(sum('pro_monthly')).toBe(2000)
    expect(days.find((d) => d.key === 'prod_pro')?.connectionId).toBe(stripe.connectionId)
    expect(customers.find((c) => c.key === 'prod_basic')?.customers).toBe(1)
  })

  it('takes the customer country when a payment does not say it', async () => {
    const { days, customers } = await revenueBreakdown(client, scope, 'UTC', 'country')
    const sum = (key: string) =>
      days.filter((d) => d.key === key).reduce((s, d) => s + d.paid - d.refunded, 0)
    // ch_1 and ch_3 from cus_1 (BR); ch_2 and the refund from cus_2 (PT).
    expect(sum('BR')).toBe(2000)
    expect(sum('PT')).toBe(800)
    expect(sum('US')).toBe(2000)
    expect(customers.find((c) => c.key === 'BR')?.customers).toBe(1)
  })

  it('names the channel by store for RevenueCat and by gateway otherwise', async () => {
    const { days } = await revenueBreakdown(client, scope, 'UTC', 'channel')
    expect(new Set(days.map((d) => d.key))).toEqual(new Set(['stripe', 'app_store']))
  })

  it('splits MRR at a moment by plan, country and channel', async () => {
    const slices = await mrrBreakdown(client, org, [project], new Date('2026-11-30T00:00:00Z'))
    const by = (pick: (s: (typeof slices)[number]) => string, key: string) =>
      slices.filter((s) => pick(s) === key).reduce((n, s) => n + s.mrr, 0)
    expect(by((s) => s.plan, 'prod_pro')).toBe(1000)
    expect(by((s) => s.plan, 'prod_basic')).toBe(500)
    expect(by((s) => s.channel, 'app_store')).toBe(2000)
    expect(by((s) => s.country, 'PT')).toBe(500)
  })

  it('counts cancellations by reason, inferring failed payments and leaving trials out', async () => {
    const rows = await cancellationReasons(client, scope)
    const count = (reason: string) =>
      rows.filter((r) => r.reason === reason).reduce((n, r) => n + r.count, 0)
    expect(count('too_expensive')).toBe(1)
    expect(count('payment_failed')).toBe(1)
    expect(rows.reduce((n, r) => n + r.count, 0)).toBe(2)
  })

  it('keeps a known country when a later read does not say it', async () => {
    await store(stripe, {
      payments: [payment({ id: 'ch_refund', customer: 'cus_2', amount: 500 })],
    })
    const rows = await client.query({
      query: `SELECT country FROM payments FINAL WHERE org_id = {org:UUID} AND id = 'ch_refund'`,
      query_params: { org },
      format: 'JSONEachRow',
    })
    expect(await rows.json()).toEqual([{ country: 'PT' }])
  })

  it('keeps a known fee when a later read does not say it', async () => {
    const sale = { id: 'ch_fee', customer: 'cus_fee', amount: 500, at: new Date('2025-01-10') }
    await store(stripe, { payments: [payment({ ...sale, fee: 80 })] })
    await store(stripe, { payments: [payment({ ...sale, fee: null, refunded: 500 })] })
    const rows = await client.query({
      query: `SELECT toInt32(fee) AS fee, toInt32(refunded) AS refunded FROM payments FINAL
        WHERE org_id = {org:UUID} AND id = 'ch_fee'`,
      query_params: { org },
      format: 'JSONEachRow',
    })
    expect(await rows.json()).toEqual([{ fee: 80, refunded: 500 }])
  })
})
