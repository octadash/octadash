import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  type AbacateCheckout,
  type AbacateStatementItem,
  type AbacateSubscription,
  abacateCharges,
  abacateSale,
  abacateSubscription,
} from './abacatepay'
import { abacatepay, type MoneyPayment, WebhookSignatureError } from './index'

const config = { key: 'abc_prod_1', webhookSecret: 'a-secret-of-more-than-32-characters' }

const checkout = (over: Partial<AbacateCheckout>): AbacateCheckout => ({
  id: 'bill_once',
  externalId: 'order-1',
  amount: 10000,
  paidAmount: 10000,
  status: 'PAID',
  frequency: 'ONE_TIME',
  items: [{ id: 'prod_a', quantity: 1 }],
  methods: ['PIX', 'CARD'],
  customerId: 'cust_1',
  metadata: null,
  createdAt: '2026-11-20T12:00:00.000Z',
  updatedAt: '2026-11-20T12:05:00.000Z',
  ...over,
})

const move = (amount: number, kind: string, category: string, balanceEffect: string) => ({
  amount,
  kind,
  category,
  balanceEffect,
  method: kind.startsWith('CARD') ? 'CARD' : 'PIX',
})

/** A statement line; `sum` is a Pix received with its fee unless movements are given. */
const line = (
  id: string,
  checkoutId: string | null,
  paymentIntentId: string | null,
  createdAt: string,
  movements: AbacateStatementItem['movements'],
  customer = 'cust_1',
): AbacateStatementItem => ({
  id,
  checkoutId,
  paymentIntentId,
  createdAt,
  movements,
  customer: { publicId: customer },
})
const pix = (amount: number, fee = 80) => [
  move(amount, 'DEPOSIT', 'transaction', 'credit'),
  move(fee, 'WITHDRAW', 'fee', 'debit'),
]
const card = (amount: number) => [move(amount, 'CARD_APPROVED', 'transaction', 'none')]
const refund = (amount: number) => [move(amount, 'REFUND', 'refund', 'debit')]

interface Account {
  checkouts?: AbacateCheckout[]
  transparents?: AbacateCheckout[]
  subscriptionCheckouts?: AbacateCheckout[]
  links?: AbacateCheckout[]
  subscriptions?: AbacateSubscription[]
  products?: { id: string; name: string; cycle?: string | null; createdAt?: string }[]
  statement?: AbacateStatementItem[]
}

/** AbacatePay with this account: lists by date and page, and gets by id. */
function fake(account: Account, pageSize = 100) {
  const calls: string[] = []
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v2', '')
    calls.push(path + url.search)
    const q = url.searchParams
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    const lists: Record<string, { createdAt?: string }[]> = {
      '/checkouts/list': account.checkouts ?? [],
      '/transparents/list': account.transparents ?? [],
      '/subscriptions/checkouts/list': account.subscriptionCheckouts ?? [],
      '/payment-links/list': account.links ?? [],
      '/subscriptions/list': (account.subscriptions ?? []).filter(
        (s) => !q.get('checkoutId') || s.checkoutId === q.get('checkoutId'),
      ),
      '/products/list': account.products ?? [],
      '/bank-statement/list': (account.statement ?? []).filter((i) =>
        i.movements.some((m) => m.kind === q.get('kind')),
      ),
    }
    const list = lists[path]
    if (list) {
      const from = q.get('startDate') ?? ''
      const to = q.get('endDate') ?? '9999'
      const inRange = list.filter((i) => {
        const day = (i.createdAt ?? '').slice(0, 10)
        return !i.createdAt || (day >= from && day <= to)
      })
      const start = Number(q.get('after') ?? 0)
      const next = start + pageSize
      const hasMore = next < inRange.length
      return json({
        data: inRange.slice(start, next),
        success: true,
        error: null,
        pagination: { hasMore, next: hasMore ? String(next) : null, before: null },
      })
    }
    const gets: Record<string, AbacateCheckout[]> = {
      '/checkouts/get': account.checkouts ?? [],
      '/transparents/get': account.transparents ?? [],
      '/subscriptions/checkouts/get': account.subscriptionCheckouts ?? [],
      '/payment-links/get': account.links ?? [],
    }
    const found = gets[path]?.find((c) => c.id === q.get('id'))
    if (found) return json({ data: found, success: true, error: null })
    return json({ data: null, success: false, error: 'Billing not found' }, 404)
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

async function read(account: Account, since: string, pageSize?: number) {
  const { fetch, calls } = fake(account, pageSize)
  const rows: MoneyPayment[] = []
  for await (const page of abacatepay.payments(config, { fetch }, new Date(since)))
    rows.push(...page)
  return { rows, calls, by: new Map(rows.map((p) => [p.id, p])) }
}

const hook = (body: unknown, headers: Record<string, string> = {}, received = '2026-11-20T12:06') =>
  ({
    body: JSON.stringify(body),
    headers: new Headers({ 'x-webhook-secret': config.webhookSecret, ...headers }),
    received: new Date(`${received}:00Z`),
  }) as const

const account: Account = {
  checkouts: [
    checkout({}),
    checkout({ id: 'bill_open', status: 'PENDING', paidAmount: null }),
    checkout({ id: 'bill_free', status: 'REDEEMED', paidAmount: 0 }),
  ],
  transparents: [
    checkout({
      id: 'pix_char_api',
      amount: 5000,
      paidAmount: null,
      platformFee: 80,
      externalId: null,
      items: [],
      methods: [],
      customerId: null,
      metadata: { product: 'acme-shop', account: 'x' },
    }),
    checkout({ id: 'pix_char_left', status: 'EXPIRED', paidAmount: null }),
    checkout({ id: 'card_no', status: 'FAILED', amount: 700, paidAmount: null, platformFee: null }),
    // The charge behind bill_once, were AbacatePay to list it too.
    checkout({ id: 'pix_char_once' }),
  ],
  subscriptionCheckouts: [
    checkout({
      id: 'bill_sub',
      frequency: 'SUBSCRIPTION',
      amount: 2990,
      paidAmount: 2990,
      externalId: 'plan-1',
      items: [{ id: 'prod_plan', quantity: 1 }],
      createdAt: '2026-10-20T12:00:00.000Z',
    }),
  ],
  links: [checkout({ id: 'bill_link', frequency: 'MULTIPLE_PAYMENTS', externalId: null })],
  subscriptions: [
    {
      id: 'subs_1',
      checkoutId: 'bill_sub',
      customerId: 'cust_1',
      amount: 2990,
      status: 'ACTIVE',
      trialEndsAt: null,
      createdAt: '2026-10-20T12:00:05.000Z',
    },
  ],
  products: [
    { id: 'prod_a', name: 'Keychain', cycle: null },
    { id: 'prod_plan', name: 'Pro', cycle: 'MONTHLY' },
  ],
  statement: [
    line('tran_1', 'bill_once', 'char_once', '2026-11-20T12:04:50.000Z', pix(10000)),
    line('tran_2', null, 'char_api', '2026-11-20T12:04:00.000Z', pix(5000), 'cust_9'),
    line('tran_3', 'bill_sub', 'card_oct', '2026-10-20T12:00:04.000Z', card(2990)),
    line('tran_4', 'bill_sub', 'card_nov', '2026-11-20T12:00:04.000Z', card(2990)),
    line('tran_5', 'bill_link', 'char_l1', '2026-11-20T13:00:00.000Z', pix(10000), 'cust_2'),
    line('tran_6', 'bill_link', 'char_l2', '2026-11-20T14:00:00.000Z', pix(10000), 'cust_3'),
    // A Pix to the account's key: money, but not a sale.
    line('tran_7', null, 'char_key', '2026-11-20T15:00:00.000Z', pix(99900)),
    line('tran_8', null, null, '2026-11-20T15:00:00.000Z', pix(99900)),
  ],
}

describe('abacatepay payments', () => {
  it('reads each sale once, whichever list it shows in', async () => {
    const { rows, by } = await read(account, '2026-10-01T12:00:00Z')
    expect(rows.map((p) => p.id).sort()).toEqual([
      'bill_once',
      'card_no',
      'card_nov',
      'card_oct',
      'char_api',
      'char_l1',
      'char_l2',
    ])
    expect(by.get('bill_once')).toEqual({
      id: 'bill_once',
      status: 'paid',
      amount: 10000,
      refunded: 0,
      fee: 80,
      currency: 'BRL',
      method: 'pix',
      customer: 'cust_1',
      subscriptionId: '',
      at: new Date('2026-11-20T12:04:50.000Z'),
      failure: '',
      products: ['prod_a'],
      tag: 'order-1',
      country: 'BR',
    })
    expect(by.get('char_api')).toMatchObject({
      amount: 5000,
      fee: 80,
      method: 'pix',
      customer: 'cust_9',
      tag: 'acme-shop',
    })
    expect(by.get('card_no')).toMatchObject({ status: 'failed', method: 'card', refunded: 0 })
    expect(by.get('card_nov')).toMatchObject({
      status: 'paid',
      amount: 2990,
      fee: null,
      method: 'card',
      subscriptionId: 'subs_1',
      products: ['prod_plan'],
      tag: 'plan-1',
      at: new Date('2026-11-20T12:00:04.000Z'),
    })
    expect(by.get('char_l2')).toMatchObject({ customer: 'cust_3', subscriptionId: '', tag: '' })
    // Nothing but the sales: 100 + 50 + 2 x 29.90 + 2 x 100.
    const paid = rows.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amount, 0)
    expect(paid).toBe(10000 + 5000 + 2990 * 2 + 20000)
  })

  it('reads the same across pages', async () => {
    const whole = await read(account, '2026-10-01T12:00:00Z')
    const small = await read(account, '2026-10-01T12:00:00Z', 1)
    expect([...small.by].sort()).toEqual([...whole.by].sort())
  })

  it('finds a sale made before the window that was paid or refunded in it', async () => {
    const late: Account = {
      ...account,
      checkouts: [
        checkout({ id: 'bill_boleto', createdAt: '2026-11-10T12:00:00.000Z' }),
        checkout({
          id: 'bill_back',
          status: 'REFUNDED',
          createdAt: '2026-11-01T12:00:00.000Z',
        }),
      ],
      transparents: [
        checkout({
          id: 'pix_char_old',
          amount: 700,
          paidAmount: null,
          status: 'REFUNDED',
          createdAt: '2026-11-02T12:00:00.000Z',
        }),
      ],
      statement: [
        line('t1', 'bill_boleto', 'bole_1', '2026-11-20T10:00:00.000Z', pix(10000, 250)),
        line('t2', 'bill_back', 'char_b', '2026-11-01T12:01:00.000Z', pix(10000)),
        line('t3', 'bill_back', 'char_b', '2026-11-20T11:00:00.000Z', refund(10000)),
        line('t4', 'bill_sub', 'card_oct', '2026-10-20T12:00:04.000Z', card(2990)),
        line('t5', 'bill_sub', 'card_oct', '2026-11-20T11:00:00.000Z', refund(1000)),
        line('t6', null, 'char_old', '2026-11-02T12:01:00.000Z', pix(700)),
        line('t7', null, 'char_old', '2026-11-20T11:00:00.000Z', refund(700)),
      ],
    }
    const { by } = await read(late, '2026-11-18T12:00:00Z')
    expect([...by.keys()].sort()).toEqual(['bill_back', 'bill_boleto', 'card_oct', 'char_old'])
    expect(by.get('bill_boleto')).toMatchObject({
      status: 'paid',
      fee: 250,
      at: new Date('2026-11-20T10:00:00.000Z'),
    })
    expect(by.get('bill_back')).toMatchObject({
      status: 'refunded',
      refunded: 10000,
      at: new Date('2026-11-01T12:01:00.000Z'),
    })
    expect(by.get('card_oct')).toMatchObject({
      status: 'paid',
      amount: 2990,
      refunded: 1000,
      at: new Date('2026-10-20T12:00:04.000Z'),
    })
    expect(by.get('char_old')).toMatchObject({ status: 'refunded', refunded: 700 })
  })

  it('lists the checkouts whole when there are many to look up', async () => {
    const many = Array.from({ length: 60 }, (_, i) => i)
    const { rows, calls } = await read(
      {
        subscriptionCheckouts: many.map((i) =>
          checkout({ id: `bill_s${i}`, frequency: 'SUBSCRIPTION' }),
        ),
        subscriptions: many.map((i) => ({
          id: `subs_${i}`,
          checkoutId: `bill_s${i}`,
          customerId: 'cust_1',
          amount: 100,
          status: 'ACTIVE',
          createdAt: '2026-11-20T12:00:00.000Z',
        })),
        statement: many.map((i) =>
          line(`t${i}`, `bill_s${i}`, `char_${i}`, '2026-11-20T12:00:00.000Z', pix(100)),
        ),
      },
      '2026-11-19T12:00:00Z',
    )
    expect(rows).toHaveLength(60)
    expect(new Set(rows.map((r) => r.subscriptionId)).size).toBe(60)
    expect(calls.length).toBeLessThan(15)
  })

  it('takes the fee from what left the balance, not from the checkout', () => {
    const charges = abacateCharges([
      {
        id: 'tran_small',
        movements: [
          {
            amount: 100,
            kind: 'DEPOSIT',
            method: 'PIX',
            category: 'transaction',
            balanceEffect: 'credit',
          },
          { amount: 80, kind: 'WITHDRAW', category: 'fee', balanceEffect: 'debit' },
          { amount: 20, kind: 'INTERNAL', category: 'fee', balanceEffect: 'none' },
        ],
        createdAt: '2026-11-20T12:00:00.000Z',
        checkoutId: 'bill_small',
        paymentIntentId: 'char_small',
      },
    ])
    const small = checkout({ id: 'bill_small', amount: 100, paidAmount: 100, platformFee: 100 })
    expect(abacateSale(small, [...charges.values()])?.fee).toBe(80)
    // Until the statement has the line, the checkout's number is what there is.
    expect(abacateSale(small)?.fee).toBe(100)
  })

  it('adds up the lines of one charge, and takes back an undone refund', () => {
    const at = '2026-11-20T12:00:00.000Z'
    const charges = abacateCharges([
      line('t1', 'bill_1', 'card_1', at, card(1000)),
      line('t2', 'bill_1', 'card_1', at, card(1000)),
      line('t3', 'bill_1', 'card_1', at, refund(2000)),
      line('t4', 'bill_1', 'card_1', at, [move(2000, 'REFUND', 'reversal', 'credit')]),
    ])
    expect(charges.get('card_1')).toMatchObject({ amount: 2000, refunded: 0, method: 'card' })
  })
})

describe('abacatepay subscriptions', () => {
  it('reads the monthly price from the product, and the state', async () => {
    const list: AbacateSubscription[] = [
      ...(account.subscriptions ?? []),
      {
        ...(account.subscriptions?.[0] as AbacateSubscription),
        id: 'subs_end',
        status: 'CANCELLED',
        updatedAt: '2026-11-05T12:00:00.000Z',
      },
      { ...(account.subscriptions?.[0] as AbacateSubscription), id: 'subs_new', status: 'PENDING' },
    ]
    const { fetch } = fake({ ...account, subscriptions: list })
    const rows = []
    for await (const page of abacatepay.subscriptions(config, { fetch })) rows.push(...page)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({
      id: 'subs_1',
      status: 'active',
      mrr: 2990,
      currency: 'BRL',
      customer: 'cust_1',
      startedAt: new Date('2026-10-20T12:00:05.000Z'),
      canceledAt: null,
      trialEnd: null,
      products: ['prod_plan'],
      tag: 'plan-1',
    })
    expect(rows[1]).toMatchObject({
      status: 'canceled',
      canceledAt: new Date('2026-11-05T12:00:00.000Z'),
    })
  })

  it('knows cycles, trials and late renewals', () => {
    const now = new Date('2026-11-20T12:00:00Z')
    const base: AbacateSubscription = {
      id: 'subs_1',
      amount: 12000,
      status: 'ACTIVE',
      createdAt: '2026-01-20T12:00:00.000Z',
    }
    const from = { checkout: null }
    expect(abacateSubscription(base, { ...from, cycle: 'ANNUALLY' }, now).mrr).toBe(1000)
    expect(abacateSubscription(base, { ...from, cycle: 'QUARTERLY' }, now).mrr).toBe(4000)
    // Without a product to ask, the length of the paid period says it.
    const period = {
      ...base,
      currentPeriodStart: '2026-11-10T12:00:00.000Z',
      currentPeriodEnd: '2026-12-10T12:00:00.000Z',
    }
    expect(abacateSubscription(period, from, now)).toMatchObject({ mrr: 12000, status: 'active' })
    expect(abacateSubscription(base, from, now).mrr).toBeNull()
    expect(
      abacateSubscription({ ...base, trialEndsAt: '2026-11-27T12:00:00.000Z' }, from, now),
    ).toMatchObject({ status: 'trialing', trialEnd: new Date('2026-11-27T12:00:00.000Z') })
    expect(
      abacateSubscription({ ...period, currentPeriodEnd: '2026-11-18T12:00:00.000Z' }, from, now)
        .status,
    ).toBe('past_due')
  })
})

describe('abacatepay webhook', () => {
  const event = (name: string, data: unknown, id = 'log_1') => ({
    id,
    event: name,
    apiVersion: 2,
    devMode: false,
    data,
  })
  const customer = { id: 'cust_1' }

  it('refuses a wrong secret', async () => {
    const { fetch } = fake({})
    const body = event('checkout.completed', { checkout: checkout({}) })
    for (const headers of [{ 'x-webhook-secret': 'other' }, { 'x-webhook-secret': '' }])
      await expect(abacatepay.webhook(hook(body, headers), config, { fetch })).rejects.toThrow(
        WebhookSignatureError,
      )
    await expect(abacatepay.webhook(hook(body), { key: 'abc_prod_1' }, { fetch })).rejects.toThrow(
      WebhookSignatureError,
    )
  })

  it('takes Standard Webhooks signatures', async () => {
    const { fetch } = fake({})
    const body = event('checkout.completed', { checkout: checkout({}) })
    const input = hook(body)
    const timestamp = String(input.received.getTime() / 1000)
    const sign = (secret: string) =>
      `v1,${createHmac('sha256', secret).update(`msg_1.${timestamp}.${input.body}`).digest('base64')}`
    const send = (signature: string, at = timestamp) =>
      abacatepay.webhook(
        {
          ...input,
          headers: new Headers({
            'webhook-id': 'msg_1',
            'webhook-timestamp': at,
            'webhook-signature': signature,
          }),
        },
        config,
        { fetch },
      )
    const good = sign(config.webhookSecret)
    expect((await send(`v1,old ${good}`)).payments).toHaveLength(1)
    await expect(send(sign('other'))).rejects.toThrow(WebhookSignatureError)
    await expect(send(good, String(Number(timestamp) - 600))).rejects.toThrow('too old')
    await expect(send(good, 'soon')).rejects.toThrow('too old')
  })

  it('gives a one-time sale the id the read gives it', async () => {
    const { fetch } = fake(account)
    const result = await abacatepay.webhook(
      hook(
        event('checkout.completed', {
          checkout: checkout({ platformFee: 80 }),
          customer,
          payerInformation: { method: 'PIX' },
        }),
      ),
      config,
      { fetch },
    )
    expect(result.eventId).toBe('log_1')
    expect(result.payments).toEqual([
      expect.objectContaining({
        id: 'bill_once',
        status: 'paid',
        amount: 10000,
        fee: 80,
        method: 'pix',
        customer: 'cust_1',
        at: new Date('2026-11-20T12:05:00.000Z'),
      }),
    ])
    const api = await abacatepay.webhook(
      hook(
        event('transparent.completed', {
          transparent: account.transparents?.[0],
          customer: { id: 'cust_9' },
        }),
      ),
      config,
      { fetch },
    )
    expect(api.payments[0]).toMatchObject({ id: 'char_api', customer: 'cust_9', tag: 'acme-shop' })
  })

  it('gives a renewal the same payment as the read, from the statement', async () => {
    const { fetch } = fake(account)
    const sub = account.subscriptionCheckouts?.[0]
    const paid = await abacatepay.webhook(
      hook(event('checkout.completed', { checkout: sub, customer })),
      config,
      { fetch },
    )
    const { by } = await read(account, '2026-10-01T12:00:00Z')
    expect(paid.payments).toEqual([by.get('card_nov')])
    // The subscription's own event brings no payment: the one above is it.
    const renewed = await abacatepay.webhook(
      hook(
        event('subscription.renewed', {
          subscription: {
            id: 'subs_1',
            amount: 2990,
            status: 'ACTIVE',
            frequency: 'MONTHLY',
            createdAt: '2026-10-20T12:00:05.000Z',
          },
          checkout: sub,
          customer,
          payment: { id: 'card_nov', status: 'APPROVED', amount: 2990 },
        }),
      ),
      config,
      { fetch },
    )
    expect(renewed.payments).toEqual([])
    expect(renewed.subscriptions).toEqual([
      expect.objectContaining({ id: 'subs_1', status: 'active', mrr: 2990, customer: 'cust_1' }),
    ])
    expect(renewed.subscriptions[0]).not.toHaveProperty('trialEnd')
  })

  it('leaves a renewal to the next read when the statement does not answer', async () => {
    const fetch = (async () =>
      new Response('{"error":"down"}', { status: 500 })) as typeof globalThis.fetch
    const result = await abacatepay.webhook(
      hook(event('checkout.completed', { checkout: account.subscriptionCheckouts?.[0], customer })),
      config,
      { fetch },
    )
    expect(result.payments).toEqual([])
  })

  it('reads refused charges and why a subscription ended', async () => {
    const { fetch } = fake(account)
    const subscription = {
      id: 'subs_1',
      amount: 2990,
      status: 'ACTIVE',
      frequency: 'MONTHLY',
      createdAt: '2026-10-20T12:00:05.000Z',
    }
    const send = (name: string, data: object, id?: string) =>
      abacatepay.webhook(hook(event(name, { subscription, customer, ...data }, id)), config, {
        fetch,
      })
    const failed = await send('subscription.payment_failed', {
      payment: { id: 'card_f', status: 'FAILED', amount: 2990, createdAt: '2026-11-20T12:00:00Z' },
    })
    expect(failed.payments[0]).toMatchObject({
      id: 'card_f',
      status: 'failed',
      subscriptionId: 'subs_1',
      method: 'card',
    })
    expect(failed.subscriptions[0]?.status).toBe('past_due')
    // Without the refused charge, the event is the id: never the last paid one.
    const other = await send(
      'subscription.payment_failed',
      { payment: { id: 'card_nov', status: 'APPROVED', amount: 2990 } },
      'log_7',
    )
    expect(other.payments[0]).toMatchObject({ id: 'log_7', status: 'failed', amount: 2990 })

    const end = async (cancelledDueTo: string | null) =>
      (
        await send('subscription.cancelled', {
          subscription: {
            ...subscription,
            status: 'CANCELLED',
            canceledAt: '2026-11-20T12:00:00.000Z',
            cancelledDueTo,
          },
        })
      ).subscriptions[0]
    expect(await end('max_payment_retries_exceeded')).toMatchObject({
      status: 'canceled',
      canceledAt: new Date('2026-11-20T12:00:00.000Z'),
      endReason: 'involuntary',
      cancelReason: 'payment_failed',
    })
    expect(await end('Cancelada pelo cliente no portal: caro')).toMatchObject({
      endReason: 'voluntary',
    })
    expect(await end(null)).not.toHaveProperty('endReason')
    expect(
      (await send('subscription.trial_started', { payment: { id: 'card_t', amount: 0 } }))
        .subscriptions[0]?.status,
    ).toBe('trialing')
  })

  it('counts an open or lost dispute as given back, and a won one as paid', async () => {
    const { fetch } = fake(account)
    const send = async (name: string, status: string) =>
      (
        await abacatepay.webhook(
          hook(event(name, { checkout: checkout({ status }), customer }), {}, '2026-12-20T12:00'),
          config,
          { fetch },
        )
      ).payments[0]
    expect(await send('checkout.disputed', 'UNDER_DISPUTE')).toMatchObject({
      status: 'refunded',
      dispute: 'open',
      refunded: 10000,
      // When it was paid, not when it was disputed.
      at: new Date('2026-11-20T12:04:50.000Z'),
    })
    expect(await send('checkout.disputed', 'PAID')).toMatchObject({
      status: 'paid',
      dispute: 'won',
    })
    expect(await send('checkout.lost', 'REFUNDED')).toMatchObject({
      status: 'refunded',
      dispute: 'lost',
    })
    expect((await send('checkout.refunded', 'REFUNDED'))?.dispute).toBeUndefined()
  })

  it('ignores events that are not sales', async () => {
    const { fetch } = fake({})
    for (const body of [
      event('payout.completed', { payout: {} }),
      event('checkout.completed', null),
    ])
      expect(await abacatepay.webhook(hook(body), config, { fetch })).toMatchObject({
        payments: [],
        subscriptions: [],
      })
  })
})

describe('abacatepay account', () => {
  it('names the permissions the key is missing', async () => {
    const answer = (refused: RegExp, message = 'Insufficient permissions') =>
      (async (input: string | URL | Request) =>
        refused.test(String(input))
          ? new Response(JSON.stringify({ data: null, success: false, error: message }), {
              status: 401,
            })
          : new Response('{"data":[],"success":true,"error":null}')) as typeof globalThis.fetch
    expect(await abacatepay.check(config, { fetch: answer(/never/) })).toEqual({ ok: true })
    expect(await abacatepay.check(config, { fetch: answer(/products|statement/) })).toEqual({
      ok: false,
      message: 'missing permission: PRODUCT:READ, BANK_STATEMENT:READ',
    })
    expect(await abacatepay.check(config, { fetch: answer(/./, 'Unauthorized') })).toEqual({
      ok: false,
      message: 'Unauthorized',
    })
  })

  it('makes its webhook and takes the old one of the same address away', async () => {
    const calls: { path: string; body: { events?: string[]; secret?: string } }[] = []
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      const path = url.pathname.replace('/v2', '') + url.search
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      calls.push({ path, body })
      if (path.startsWith('/webhooks/list'))
        return new Response(
          JSON.stringify({
            data: [
              { id: 'webh_old', endpoint: 'https://octa.example.test/hooks/abacatepay/abc' },
              { id: 'webh_app', endpoint: 'https://app.example.test/webhook' },
            ],
            success: true,
          }),
        )
      // An API that does not know the newer events yet.
      if (path === '/webhooks/create' && body.events.includes('subscription.payment_failed'))
        return new Response('{"success":false,"error":"Invalid event"}', { status: 422 })
      return new Response('{"data":{"id":"webh_new"},"success":true,"error":null}')
    }) as typeof globalThis.fetch
    expect(
      await abacatepay.createWebhook?.(
        config,
        {
          url: 'https://octa.example.test/hooks/abacatepay/abc',
          token: 'tok',
          email: 'me@example.test',
          name: 'Octadash',
        },
        { fetch },
      ),
    ).toEqual({ id: 'webh_new' })
    const made = calls.filter((c) => c.path === '/webhooks/create')
    expect(made).toHaveLength(2)
    expect(made[1]?.body).toMatchObject({ secret: 'tok' })
    expect(made[1]?.body.events).toContain('checkout.completed')
    expect(calls.filter((c) => c.path.startsWith('/webhooks/delete')).map((c) => c.path)).toEqual([
      '/webhooks/delete?id=webh_old',
    ])
  })

  it('reads products and the balance', async () => {
    const { fetch } = fake(account)
    expect(await abacatepay.products(config, { fetch })).toEqual([
      { id: 'prod_a', name: 'Keychain' },
      { id: 'prod_plan', name: 'Pro' },
    ])
    const store = (async () =>
      new Response(
        '{"data":{"id":"store_1","balance":{"available":50000,"pending":10000,"blocked":5}},"success":true}',
      )) as typeof globalThis.fetch
    expect(await abacatepay.balance?.(config, { fetch: store })).toEqual({
      available: [{ currency: 'BRL', amount: 50000 }],
      incoming: [{ currency: 'BRL', amount: 10000 }],
    })
  })
})
