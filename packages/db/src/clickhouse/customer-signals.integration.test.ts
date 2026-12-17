import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import {
  BUYING_PATH,
  checkoutErrors,
  customerMrrNow,
  newCustomerSightings,
  salesPace,
} from './customer-signals'
import { type ErrorRow, insertErrors } from './errors'
import { insertEvents, toClickHouseTime } from './events'
import { migrateClickHouse } from './migrate'
import { type StorablePayment, type StorableSubscription, storeMoney } from './money'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000054a1'
const project = '00000000-0000-4000-8000-0000000054a2'
const connection = {
  orgId: org,
  connectionId: '00000000-0000-4000-8000-0000000054a3',
  gateway: 'stripe',
}
const now = new Date('2026-12-15T12:00:00Z')
const ago = (days: number, hours = 0) =>
  new Date(now.getTime() - days * 86_400_000 - hours * 3_600_000)

const payment = (id: string, customer: string, at: Date, status = 'paid'): StorablePayment => ({
  id,
  status: status as StorablePayment['status'],
  amount: 1000,
  refunded: 0,
  fee: null,
  currency: 'BRL',
  method: 'card',
  customer,
  subscriptionId: '',
  at,
  failure: '',
  products: [],
  tag: '',
})

const subscription = (
  extra: Partial<StorableSubscription> & { id: string },
): StorableSubscription => ({
  status: 'active',
  mrr: 2990,
  currency: 'BRL',
  customer: 'cus_a',
  startedAt: ago(60),
  canceledAt: null,
  products: [],
  tag: '',
  ...extra,
})

const named = (customer: string, at: Date) => ({
  org_id: org,
  project_id: project,
  source_id: '00000000-0000-0000-0000-000000000000',
  uuid: randomUUID(),
  timestamp: toClickHouseTime(at),
  received_at: toClickHouseTime(at),
  event: 'opened',
  distinct_id: customer,
  session_id: '',
  properties: JSON.stringify({ $customer: customer }),
})

const error = (path: string, person: string, at: Date): ErrorRow => ({
  org_id: org,
  project_id: project,
  source_id: '00000000-0000-0000-0000-000000000000',
  issue_id: randomUUID(),
  event_id: randomUUID(),
  fingerprint: 'f',
  timestamp: toClickHouseTime(at),
  received_at: toClickHouseTime(at),
  type: 'TypeError',
  value: 'x',
  level: 'error',
  handled: 0,
  platform: 'javascript',
  sdk: '',
  release: '',
  environment: '',
  culprit: '',
  url: `https://shop.example.com${path}`,
  path,
  browser: '',
  os: '',
  country: '',
  person,
  exception: '[]',
  breadcrumbs: '[]',
  tags: '{}',
  trace_id: '',
})

describe.skipIf(!chUrl)('money signals (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    for (const table of ['payments', 'subscriptions', 'subscription_versions', 'events', 'errors'])
      await client.command({ query: `DELETE FROM ${table} WHERE org_id = '${org}'` })
    const payments: StorablePayment[] = []
    // The 4 weeks before: 4 new customers, all seen after paying.
    for (let i = 0; i < 4; i++)
      payments.push(payment(`old_${i}`, `cus_old_${i}`, ago(10 + i * 5, 12)))
    // The last week: 3 new customers, one seen; one paid today (grace day).
    payments.push(payment('new_0', 'cus_new_0', ago(3, 12)))
    payments.push(payment('new_1', 'cus_new_1', ago(4, 12)))
    payments.push(payment('new_2', 'cus_new_2', ago(5, 12)))
    payments.push(payment('today', 'cus_today', ago(0, 8)))
    // A renewal of an old customer is not a new customer.
    payments.push(payment('renew', 'cus_old_0', ago(2, 12)))
    // Sales at 10:00 to 12:00 each of the 28 days before, none today.
    for (let d = 1; d <= 28; d++) payments.push(payment(`sale_${d}`, '', ago(d, 1)))
    await storeMoney(client, connection, () => project, {
      payments,
      subscriptions: [
        subscription({ id: 'sub_a' }),
        subscription({ id: 'sub_b', customer: 'cus_b', mrr: 1000 }),
        subscription({ id: 'sub_trial', customer: 'cus_t', status: 'trialing' }),
        subscription({ id: 'sub_gone', customer: 'cus_g', canceledAt: ago(5), status: 'canceled' }),
      ],
    })
    await insertEvents(client, [
      ...[0, 1, 2, 3].map((i) => named(`cus_old_${i}`, ago(9 + i * 5))),
      named('cus_new_0', ago(2)),
      // Named before paying only: not seen after.
      named('cus_new_1', ago(6)),
    ])
    await insertErrors(client, [
      error('/checkout', 'p1', ago(0, 1)),
      error('/checkout', 'p2', ago(0, 2)),
      error('/billing/plan', 'p3', ago(0, 3)),
      error('/dashboard', 'p4', ago(0, 1)),
      error('/checkout', 'p5', ago(1)),
    ])
  })

  it('counts new customers the product did not name after paying', async () => {
    const [row] = await newCustomerSightings(client, org, [project], now)
    expect(row).toEqual({
      projectId: project,
      recent: 3,
      recentUnseen: 2,
      before: 4,
      beforeUnseen: 0,
    })
  })

  it('reads errors on the buying path only', async () => {
    const rows = (await checkoutErrors(client, ago(0, 6), now)).filter((r) => r.orgId === org)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ projectId: project, people: 3, events: 3 })
    expect(rows[0]?.pages[0]).toBe('/checkout')
  })

  it('compares sales with the same hours of the days before', async () => {
    const [row] = await salesPace(client, [project], now, 6)
    expect(row?.recent).toBe(0)
    expect(row?.usual).toBe(1)
  })

  it('sums what each customer pays a month now', async () => {
    const rows = await customerMrrNow(client, org, [project], now)
    expect(rows.map((r) => r.mrr).sort()).toEqual([1000, 2990])
  })

  it('matches buying pages by word', () => {
    const re = new RegExp(BUYING_PATH.replace('(?i)', ''), 'i')
    for (const path of ['/checkout', '/billing/plan', '/assinar-agora', '/pt/planos', '/Cart'])
      expect(re.test(path), path).toBe(true)
    for (const path of ['/dashboard', '/payroll', '/blog/orders-of-magnitude', '/display'])
      expect(re.test(path), path).toBe(false)
  })
})
