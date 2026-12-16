import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './clickhouse/client'
import { toClickHouseTime } from './clickhouse/events'
import { migrateClickHouse } from './clickhouse/migrate'
import {
  buyerCounts,
  customerRevenueDays,
  insertMoneyEvent,
  insertPayments,
  insertSubscriptions,
  keptOf,
  knownSubscriptions,
  latestPayments,
  mergeSubscription,
  moneyEvents,
  mrrAt,
  mrrMovements,
  type PaymentRow,
  paymentDays,
  paymentKinds,
  paymentRates,
  type SubscriptionRow,
  storeMoney,
  subscriptionChanges,
} from './clickhouse/money'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import {
  connectionByToken,
  convertMinor,
  createConnection,
  deleteConnection,
  fxRates,
  latestFxDay,
  listConnectionProjects,
  removeConnectionProject,
  saveFxRates,
  setConnectionProject,
} from './money'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000005a1'

describe('convertMinor', () => {
  const rates = new Map([
    [
      '2026-11-26',
      new Map([
        ['BRL', 5.4],
        ['EUR', 0.9],
      ]),
    ],
    ['2026-11-28', new Map([['BRL', 5.5]])],
  ])
  it('converts at the day or the last day before it', () => {
    expect(convertMinor(1000, 'USD', 'BRL', '2026-11-28', rates)).toBe(5500)
    expect(convertMinor(5400, 'BRL', 'USD', '2026-11-27', rates)).toBe(1000)
    expect(convertMinor(900, 'EUR', 'BRL', '2026-11-28', rates)).toBe(5500)
    expect(convertMinor(100, 'USD', 'JPY', '2026-11-28', rates)).toBeNull()
    // Before the first rate: the first one there is.
    expect(convertMinor(1000, 'USD', 'BRL', '2026-01-01', rates)).toBe(5400)
  })
})

describe('mergeSubscription', () => {
  const at = (day: number) => new Date(Date.UTC(2026, 10, day))
  const s = {
    id: 'tx_1',
    status: 'active',
    mrr: 990 as number | null,
    currency: 'USD',
    customer: 'u',
    startedAt: at(1),
    canceledAt: null as Date | null,
    products: [],
    tag: '',
  }
  it('keeps the earliest start, the first end and the last price', () => {
    let kept = keptOf(undefined, s)
    const renewal = { ...s, startedAt: at(20), mrr: null, currency: '', status: 'past_due' }
    expect(mergeSubscription(kept, renewal)).toMatchObject({
      startedAt: at(1),
      mrr: 990,
      currency: 'USD',
      status: 'past_due',
    })
    kept = keptOf(kept, { ...renewal, status: 'canceled', canceledAt: at(25) })
    kept = keptOf(kept, { ...renewal, status: 'canceled', canceledAt: at(28) })
    expect(kept).toEqual({ startedAt: at(1), endedAt: at(25), mrr: 990, currency: 'USD' })
    // A new price replaces the old one.
    expect(keptOf(kept, { ...s, mrr: 1990 }).mrr).toBe(1990)
  })
})

describe.skipIf(!url)('connections and rates (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let shop = ''
  let pay = ''

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    shop = (await createProject(db, org, { name: 'Money Shop' })).id
    pay = (await createProject(db, org, { name: 'Money Pay' })).id
  })
  afterAll(async () => {
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await db.deleteFrom('fx_rate').where('day', '<', '2000-01-10').execute()
    await pool.end()
  })

  it('keeps a connection, its products and finds it by its webhook token', async () => {
    const id = randomUUID()
    const token = randomUUID().replaceAll('-', '')
    await createConnection(db, org, id, {
      integration: 'stripe',
      name: 'Stripe',
      secrets: 'v1.x',
      keyHint: '3kQ9',
      webhookToken: token,
    })
    await setConnectionProject(db, org, id, shop, { mode: 'all' })
    await setConnectionProject(db, org, id, pay, {
      mode: 'metadata',
      values: ['acme-pay', ' acme-pay'],
    })
    expect((await connectionByToken(db, 'stripe', token))?.id).toBe(id)
    expect(await connectionByToken(db, 'asaas', token)).toBeUndefined()
    const projects = await listConnectionProjects(db, org)
    expect(projects.find((p) => p.projectId === pay)?.rule).toEqual({
      mode: 'metadata',
      values: ['acme-pay'],
    })
    // By app keeps its app ids, like the other lists.
    await setConnectionProject(db, org, id, pay, { mode: 'apps', values: ['app_ios', 'app_ios'] })
    expect((await listConnectionProjects(db, org)).find((p) => p.projectId === pay)?.rule).toEqual({
      mode: 'apps',
      values: ['app_ios'],
    })
    await removeConnectionProject(db, org, id, pay)
    expect(await listConnectionProjects(db, org)).toHaveLength(1)
    expect(await deleteConnection(db, org, id)).toBe(true)
    expect(await listConnectionProjects(db, org)).toHaveLength(0)
  })

  it('saves rates and reads the day before a period too', async () => {
    await saveFxRates(db, [
      { day: '2000-01-01', currency: 'BRL', perUsd: 1.8 },
      { day: '2000-01-03', currency: 'BRL', perUsd: 1.9 },
      { day: '2000-01-03', currency: 'EUR', perUsd: 1.0 },
    ])
    await saveFxRates(db, [{ day: '2000-01-03', currency: 'BRL', perUsd: 1.85 }])
    const rates = await fxRates(db, '2000-01-02', '2000-01-05')
    expect([...rates.keys()]).toEqual(['2000-01-01', '2000-01-03'])
    expect(rates.get('2000-01-03')?.get('BRL')).toBe(1.85)
    expect(await latestFxDay(db)).not.toBeNull()
  })
})

describe.skipIf(!chUrl)('money queries (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(chUrl ?? '')
  const project = randomUUID()
  const other = randomUUID()
  const connection = randomUUID()
  const T0 = new Date('2026-11-28T12:00:00Z')
  const at = (minutes: number) => toClickHouseTime(new Date(T0.getTime() + minutes * 60_000))
  const payment = (
    id: string,
    minutes: number,
    status: string,
    amount: number,
    currency = 'USD',
  ): PaymentRow => ({
    org_id: org,
    project_id: project,
    connection_id: connection,
    gateway: 'stripe',
    id,
    status,
    amount,
    refunded: status === 'refunded' ? amount : 0,
    fee: 30,
    currency,
    method: 'card',
    customer: 'c',
    subscription_id: '',
    at: at(minutes),
    failure: status === 'failed' ? 'card_declined' : '',
    updated_at: at(minutes),
  })
  const subscription = (
    id: string,
    started: number,
    ended: number | null,
    mrr: number,
    status = ended === null ? 'active' : 'canceled',
  ): SubscriptionRow => ({
    org_id: org,
    project_id: project,
    connection_id: connection,
    gateway: 'stripe',
    id,
    status,
    mrr,
    currency: 'USD',
    customer: `cus_${id}`,
    started_at: at(started * 1440),
    canceled_at: ended === null ? null : at(ended * 1440),
    updated_at: at(0),
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await insertPayments(client, [
      payment('ch_1', -30, 'paid', 1000),
      payment('ch_2', -20, 'failed', 1000),
      payment('ch_3', -10, 'paid', 2000, 'BRL'),
      payment('ch_4', -1500, 'paid', 500),
    ])
    // ch_1 refunded later: the newer row replaces it.
    await insertPayments(client, [{ ...payment('ch_1', -30, 'refunded', 1000), updated_at: at(5) }])
    // A payment moved to another product counts there only.
    await insertPayments(client, [
      { ...payment('ch_4', -1500, 'paid', 500), project_id: other, updated_at: at(6) },
    ])
    await insertSubscriptions(client, [
      subscription('s1', -60, null, 2900),
      subscription('s2', -40, -5, 1000),
      subscription('s3', -2, null, 5000),
      subscription('s4', -1, null, 9900, 'trialing'),
    ])
  })
  afterAll(async () => {
    await client.command({ query: `ALTER TABLE payments DELETE WHERE org_id = '${org}'` })
    await client.command({ query: `ALTER TABLE subscriptions DELETE WHERE org_id = '${org}'` })
    await client.command({
      query: `ALTER TABLE subscription_versions DELETE WHERE org_id = '${org}'`,
    })
    await client.command({ query: `ALTER TABLE money_events DELETE WHERE org_id = '${org}'` })
    await client.close()
  })

  const scope = {
    orgId: org,
    projectIds: [project],
    from: new Date(T0.getTime() - 86_400_000),
    to: T0,
  }

  it('sums payments per local day and currency, keeping the newest version', async () => {
    const days = await paymentDays(client, scope, 'America/Sao_Paulo')
    const usd = days.find((d) => d.currency === 'USD')
    expect(usd).toMatchObject({
      day: '2026-11-28',
      paid: 1000,
      refunded: 1000,
      paidCount: 1,
      failedCount: 1,
    })
    expect(days.find((d) => d.currency === 'BRL')?.paid).toBe(2000)
    expect(days.some((d) => d.paid === 500)).toBe(false)
  })

  it('reads MRR at each moment without trials', async () => {
    const points = await mrrAt(
      client,
      org,
      [project],
      [new Date(T0.getTime() - 30 * 86_400_000), T0],
    )
    expect(points.map((p) => p.mrr)).toEqual([2900 + 1000, 2900 + 5000])
    expect(points[1]?.customers).toBe(2)
    // The same moment asked twice counts once.
    const twice = await mrrAt(client, org, [project], [T0, T0])
    expect(twice.map((p) => p.mrr)).toEqual([2900 + 5000])
  })

  it('counts new and ended subscriptions', async () => {
    const changes = await subscriptionChanges(client, {
      ...scope,
      from: new Date(T0.getTime() - 30 * 86_400_000),
    })
    expect(changes[0]).toMatchObject({ atStart: 2, started: 1, ended: 1 })
  })

  it('gives the failure rate and the newest payments', async () => {
    const rates = await paymentRates(client, new Date(T0.getTime() - 60 * 60_000), {
      orgId: org,
      projectIds: [project],
    })
    expect(rates[0]).toMatchObject({ paid: 2, failed: 1 })
    const latest = await latestPayments(client, org, [project], 2)
    expect(latest.map((p) => p.id)).toEqual(['ch_3', 'ch_2'])
  })

  it('tells one-off sales from subscriptions and counts who bought again', async () => {
    const credits = randomUUID()
    const sale = (
      id: string,
      minutes: number,
      customer: string,
      subscription = '',
    ): PaymentRow => ({
      ...payment(id, minutes, 'paid', 900),
      project_id: credits,
      customer,
      subscription_id: subscription,
    })
    await insertPayments(client, [
      sale('cr_1', -3000, 'buyer_a'),
      sale('cr_2', -60, 'buyer_a'),
      sale('cr_3', -50, 'buyer_b'),
      sale('cr_4', -40, ''),
      { ...sale('cr_5', -30, 'buyer_c'), status: 'failed' },
    ])
    const since = new Date(T0.getTime() - 365 * 86_400_000)
    const kinds = await paymentKinds(client, org, [project, credits], since)
    // project: subscriptions and one-off charges; credits: one-off only.
    expect(kinds.find((k) => k.projectId === project)).toMatchObject({
      recurring: true,
      oneOff: true,
    })
    expect(kinds.find((k) => k.projectId === credits)).toMatchObject({
      recurring: false,
      oneOff: true,
    })

    const days = await paymentDays(client, { ...scope, projectIds: [credits] }, 'UTC')
    expect(days.reduce((n, d) => n + d.oneOffPaid, 0)).toBe(2700)
    expect(days.reduce((n, d) => n + d.oneOffCount, 0)).toBe(3)

    const buyers = await buyerCounts(client, { ...scope, projectIds: [credits] })
    // buyer_a bought before the period too; the guest checkout is not a buyer.
    expect(buyers).toEqual([{ projectId: credits, buyers: 2, returning: 1 }])
  })

  it('keeps the tax customers paid out of revenue, refunds and revenue per customer', async () => {
    const taxed = randomUUID()
    const row = (id: string, tax: number | null, refunded = 0): PaymentRow => ({
      ...payment(id, -15, refunded > 0 ? 'refunded' : 'paid', 1210, 'EUR'),
      project_id: taxed,
      tax,
      refunded,
    })
    // 1210 with 210 of tax; the same, half refunded; one without tax said.
    await insertPayments(client, [row('tx_1', 210), row('tx_2', 210, 605), row('tx_3', null)])
    const days = await paymentDays(client, { ...scope, projectIds: [taxed] }, 'UTC')
    expect(days).toHaveLength(1)
    expect(days[0]).toMatchObject({ paid: 1000 + 1000 + 1210, refunded: 500, tax: 210 + 105 })
    const perCustomer = await customerRevenueDays(client, { ...scope, projectIds: [taxed] }, 'UTC')
    expect(perCustomer.reduce((n, r) => n + r.amount, 0)).toBe(3210 - 500)
    const latest = await latestPayments(client, org, [taxed], 3)
    expect(latest.map((p) => p.tax).sort()).toEqual([210, 210, null].sort())
  })

  it('remembers when a subscription was first seen ended', async () => {
    const known = await knownSubscriptions(client, org, connection, ['s1', 's2'])
    expect([...known].filter(([, k]) => k.endedAt).map(([id]) => id)).toEqual(['s2'])
  })

  it('keeps the earliest start and the last price when a gateway leaves them out', async () => {
    const hooked = randomUUID()
    const target = { orgId: org, connectionId: hooked, gateway: 'revenuecat' }
    const sub = {
      id: 'tx_1',
      status: 'active',
      mrr: 990 as number | null,
      currency: 'USD',
      customer: 'user_1',
      startedAt: new Date(T0.getTime() - 30 * 86_400_000),
      canceledAt: null as Date | null,
      products: [],
      tag: '',
    }
    await storeMoney(client, target, () => project, { payments: [], subscriptions: [sub] }, T0)
    // A billing issue a month later: no price, a later period start.
    await storeMoney(
      client,
      target,
      () => project,
      {
        payments: [],
        subscriptions: [{ ...sub, status: 'past_due', mrr: null, currency: '', startedAt: T0 }],
      },
      new Date(T0.getTime() + 60_000),
    )
    const result = await client.query({
      query: `SELECT status, mrr, currency, started_at FROM subscriptions FINAL
        WHERE org_id = {org:UUID} AND connection_id = {c:UUID}`,
      query_params: { org, c: hooked },
      clickhouse_settings: { date_time_output_format: 'iso' },
      format: 'JSONEachRow',
    })
    const rows = await result.json<{
      status: string
      mrr: string
      currency: string
      started_at: string
    }>()
    expect(rows).toHaveLength(1)
    expect({ ...rows[0], mrr: Number(rows[0]?.mrr) }).toMatchObject({
      status: 'past_due',
      mrr: 990,
      currency: 'USD',
    })
    expect(new Date(rows[0]?.started_at ?? '').getTime()).toBe(sub.startedAt.getTime())
  })

  it('splits MRR movements per customer and keeps the price each moment had', async () => {
    const moved = randomUUID()
    const hooked = randomUUID()
    const target = { orgId: org, connectionId: hooked, gateway: 'stripe' }
    const day = (n: number) => new Date(T0.getTime() + n * 86_400_000)
    const sub = (id: string, customer: string, started: number, mrr: number) => ({
      id,
      status: 'active',
      mrr: mrr as number | null,
      currency: 'USD',
      customer,
      startedAt: day(started),
      canceledAt: null as Date | null,
      products: [],
      tag: '',
    })
    const store = (subs: ReturnType<typeof sub>[], now: Date) =>
      storeMoney(client, target, () => moved, { payments: [], subscriptions: subs }, now)
    const ended = (s: ReturnType<typeof sub>, n: number, endReason = '') => ({
      ...s,
      status: 'canceled',
      canceledAt: day(n),
      endReason: endReason as 'voluntary' | 'involuntary' | '',
    })
    const a1 = sub('a1', 'A', -60, 1000)
    const b1 = sub('b1', 'B', -60, 3000)
    const c1 = sub('c1', 'C', -60, 500)
    const e1 = sub('e1', 'E', -90, 800)
    const f1 = sub('f1', 'F', -60, 4000)
    await store([a1, b1, c1, e1, f1], day(-90))
    await store([ended(e1, -40)], day(-40))
    // A pays more from day -10; F swaps to a cheaper plan on day -8.
    await store([{ ...a1, mrr: 2000 }, sub('d1', 'D', -10, 700)], day(-10))
    await store([ended(f1, -8), sub('f2', 'F', -8, 2500)], day(-8))
    await store([ended(b1, -5, 'voluntary')], day(-5))
    // C's card failed on day -6 and the subscription ended on day -3, without a reason.
    await insertPayments(client, [
      {
        ...payment('pc1', -6 * 1440, 'failed', 500),
        project_id: moved,
        connection_id: hooked,
        subscription_id: 'c1',
      },
    ])
    await store([ended(c1, -3), sub('e2', 'E', -2, 900)], day(-3))

    const points = await mrrAt(client, org, [moved], [day(-20), T0])
    expect(points.map((p) => p.mrr)).toEqual([1000 + 3000 + 500 + 4000, 2000 + 700 + 2500 + 900])

    const [m] = await mrrMovements(client, org, [moved], [{ from: day(-30), to: T0 }])
    expect(m).toMatchObject({
      start: 8500,
      end: 6100,
      newMrr: 700,
      reactivation: 900,
      expansion: 1000,
      contraction: 1500,
      churn: 3500,
      involuntary: 500,
      customers: { new: 1, reactivated: 1, expanded: 1, contracted: 1, churned: 2 },
    })
    const m0 = m as NonNullable<typeof m>
    expect(m0.start + m0.newMrr + m0.reactivation + m0.expansion - m0.contraction - m0.churn).toBe(
      m0.end,
    )
  })

  it('keeps webhooks once each and reads them back in order, a page at a time', async () => {
    const hooked = randomUUID()
    const row = (id: string, minutes: number, body: string) => ({
      org_id: org,
      connection_id: hooked,
      gateway: 'revenuecat',
      id,
      received_at: at(minutes),
      body,
      facts: '{}',
    })
    await insertMoneyEvent(client, row('e2', 2, 'second'))
    await insertMoneyEvent(client, row('e1', 1, 'first'))
    await insertMoneyEvent(client, row('e3', 3, 'third'))
    // A retry of e3 replaces it.
    await insertMoneyEvent(client, row('e3', 4, 'third again'))
    const pages: string[][] = []
    for await (const page of moneyEvents(client, org, hooked, 2))
      pages.push(page.map((e) => e.body))
    expect(pages).toEqual([['first', 'second'], ['third again']])
  })
})
