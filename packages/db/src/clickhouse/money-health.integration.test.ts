import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { type StorablePayment, type StorableSubscription, storeMoney } from './money'
import { paymentProblems, refundsAndDisputes, trialStats } from './money-health'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000026a1'
const project = '00000000-0000-4000-8000-0000000026a2'
const connection = {
  orgId: org,
  connectionId: '00000000-0000-4000-8000-0000000026a3',
  gateway: 'stripe',
}

const payment = (extra: Partial<StorablePayment> & { id: string }): StorablePayment => ({
  status: 'paid',
  amount: 4990,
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
  mrr: 4990,
  currency: 'BRL',
  customer: 'cus_1',
  startedAt: new Date('2026-11-01T12:00:00Z'),
  canceledAt: null,
  products: [],
  tag: '',
  ...extra,
})

describe.skipIf(!chUrl)('money health (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const now = new Date('2026-12-01T00:00:00Z')
  const scope = {
    orgId: org,
    projectIds: [project],
    from: new Date('2026-11-01T00:00:00Z'),
    to: new Date('2026-12-01T00:00:00Z'),
  }
  const store = (items: { payments?: StorablePayment[]; subscriptions?: StorableSubscription[] }) =>
    storeMoney(client, connection, () => project, {
      payments: items.payments ?? [],
      subscriptions: items.subscriptions ?? [],
    })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    for (const table of ['payments', 'subscriptions', 'subscription_versions'])
      await client.command({ query: `DELETE FROM ${table} WHERE org_id = '${org}'` })
    await store({
      payments: [
        payment({ id: 'ch_paid' }),
        payment({ id: 'ch_refund', status: 'refunded', refunded: 4990 }),
        payment({ id: 'ch_partial', refunded: 1000 }),
        payment({ id: 'ch_open', status: 'refunded', refunded: 4990, dispute: 'open' }),
        payment({ id: 'ch_won', dispute: 'won' }),
        payment({ id: 'ch_lost', status: 'refunded', refunded: 4990, dispute: 'lost' }),
        payment({ id: 'ch_declined', status: 'failed', failure: 'insufficient_funds' }),
        payment({ id: 'ch_declined2', status: 'failed', failure: 'insufficient_funds' }),
        payment({ id: 'ch_expired', status: 'failed', failure: 'expired_card', amount: 990 }),
        // Refused before the period: not counted.
        payment({ id: 'ch_old_fail', status: 'failed', at: new Date('2026-10-01T12:00:00Z') }),
        // Open charges count whatever the period, up to a year old.
        payment({ id: 'pay_pending', status: 'pending', at: new Date('2026-10-20T12:00:00Z') }),
        payment({ id: 'pay_overdue', status: 'overdue', amount: 1500 }),
        payment({ id: 'pay_ancient', status: 'overdue', at: new Date('2025-06-01T12:00:00Z') }),
        // Trial payments.
        payment({ id: 'ch_t1', subscriptionId: 'sub_t1', at: new Date('2026-11-15T00:00:05Z') }),
        payment({ id: 'ch_t4', subscriptionId: 'sub_t4', at: new Date('2026-11-19T20:00:00Z') }),
        payment({
          id: 'ch_t3',
          subscriptionId: 'sub_t3',
          status: 'failed',
          at: new Date('2026-11-20T00:00:00Z'),
        }),
      ],
      subscriptions: [
        // Converted: paid at the trial's end.
        subscription({ id: 'sub_t1', trialEnd: new Date('2026-11-15T00:00:00Z') }),
        // Canceled during the trial.
        subscription({
          id: 'sub_t2',
          status: 'canceled',
          canceledAt: new Date('2026-11-16T00:00:00Z'),
          trialEnd: new Date('2026-11-16T00:00:00Z'),
        }),
        // First charge refused.
        subscription({
          id: 'sub_t3',
          status: 'past_due',
          trialEnd: new Date('2026-11-20T00:00:00Z'),
        }),
        // Charged a few hours early (an app store).
        subscription({ id: 'sub_t4', trialEnd: new Date('2026-11-20T00:00:00Z') }),
        // Still in its trial.
        subscription({
          id: 'sub_t5',
          status: 'trialing',
          startedAt: new Date('2026-11-25T00:00:00Z'),
          trialEnd: new Date('2026-12-09T00:00:00Z'),
        }),
        // No trial.
        subscription({ id: 'sub_plain', trialEnd: null }),
      ],
    })
    // A later read that does not say the trial keeps the one seen.
    await store({ subscriptions: [subscription({ id: 'sub_t1' })] })
  })

  afterAll(async () => {
    await client.close()
  })

  it('lists open charges and refusals by reason', async () => {
    const problems = await paymentProblems(client, scope, now)
    const of = (status: string, failure = '') =>
      problems.find((p) => p.status === status && p.failure === failure)
    expect(of('failed', 'insufficient_funds')).toMatchObject({ count: 2, amount: 9980 })
    expect(of('failed', 'expired_card')).toMatchObject({ count: 1, amount: 990 })
    // The trial's first charge, refused without a reason; the one before the period is out.
    expect(of('failed', '')).toMatchObject({ count: 1, amount: 4990 })
    expect(of('pending')).toMatchObject({ count: 1, amount: 4990 })
    expect(of('overdue')).toMatchObject({ count: 1, amount: 1500 })
    // The trial charge refused counts too.
    expect(problems.filter((p) => p.status === 'failed').reduce((n, p) => n + p.count, 0)).toBe(4)
  })

  it('splits refunds from chargebacks, never counting one twice', async () => {
    const [row] = await refundsAndDisputes(client, scope)
    expect(row).toMatchObject({
      refundCount: 2,
      refundAmount: 4990 + 1000,
      disputes: {
        open: { count: 1, amount: 4990 },
        won: { count: 1, amount: 4990 },
        lost: { count: 1, amount: 4990 },
      },
    })
  })

  it('counts a trial converted only with a paid charge from a day before its end', async () => {
    const [row] = await trialStats(client, scope, now)
    expect(row).toMatchObject({ ended: 4, converted: 2, inTrial: 1, started: 5 })
  })
})
