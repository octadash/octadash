import { describe, expect, it } from 'vitest'
import { asaasPayment } from './asaas'
import {
  asaas,
  matchProject,
  type ProductRule,
  paddle,
  perMonth,
  stripe,
  toMinor,
  WebhookSignatureError,
} from './index'
import { paddleSubscription } from './paddle'
import { hmacHex } from './shared'

type Route = (url: URL, init?: RequestInit) => unknown

/** A fetch that answers from a table of path → body and records what was asked. */
function fakeFetch(routes: Record<string, Route | unknown>) {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url: url.toString(), headers: (init?.headers ?? {}) as Record<string, string> })
    const route = routes[url.pathname]
    if (route === undefined) return new Response('{"error":{"message":"nope"}}', { status: 404 })
    const body = typeof route === 'function' ? (route as Route)(url, init) : route
    return new Response(JSON.stringify(body), { status: 200 })
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

const collect = async <T>(pages: AsyncGenerator<T[]>) => {
  const out: T[] = []
  for await (const page of pages) out.push(...page)
  return out
}

describe('shared', () => {
  it('turns prices into per month', () => {
    expect(perMonth(12000, 'year')).toBe(1000)
    expect(perMonth(3000, 'month', 3)).toBe(1000)
    expect(perMonth(1000, 'week')).toBe(4333)
    expect(toMinor('129.90', 'BRL')).toBe(12990)
    expect(toMinor(500, 'JPY')).toBe(500)
  })

  it('matches the most specific rule first', () => {
    const rules = [
      { projectId: 'shop', rule: { mode: 'all' as const } },
      { projectId: 'pay', rule: { mode: 'metadata' as const, values: ['acme-pay'] } },
      { projectId: 'app', rule: { mode: 'products' as const, values: ['prod_app'] } },
    ]
    expect(matchProject({ products: [], tag: 'acme-pay' }, rules)).toBe('pay')
    expect(matchProject({ products: ['prod_app'], tag: '' }, rules)).toBe('app')
    expect(matchProject({ products: ['prod_x'], tag: 'other' }, rules)).toBe('shop')
    expect(matchProject({ products: [], tag: '' }, rules.slice(1))).toBeNull()
  })

  it('gives payments of a shared account to the product that names the customer', () => {
    const rules = [
      { projectId: 'maps', rule: { mode: 'customers' as const, values: ['cus_1', 'cus_2'] } },
      { projectId: 'calls', rule: { mode: 'customers' as const, values: ['cus_3'] } },
      { projectId: 'shop', rule: { mode: 'all' as const } },
    ]
    expect(matchProject({ products: [], tag: '42', customer: 'cus_2' }, rules)).toBe('maps')
    expect(matchProject({ products: [], tag: '', customer: 'cus_3' }, rules)).toBe('calls')
    expect(matchProject({ products: [], tag: '', customer: 'cus_9' }, rules)).toBe('shop')
    expect(matchProject({ products: [], tag: '', customer: 'cus_9' }, rules.slice(0, 2))).toBeNull()
  })

  it('gives every purchase of an app to the product that picked it, new plans included', () => {
    const rules: ProductRule[] = [
      { projectId: 'notes', rule: { mode: 'apps', values: ['app_ios', 'app_android'] } },
      { projectId: 'photos', rule: { mode: 'apps', values: ['app_photos'] } },
      { projectId: 'promo', rule: { mode: 'products', values: ['launch_offer'] } },
    ]
    expect(matchProject({ products: ['new_plan'], tag: '', app: 'app_android' }, rules)).toBe(
      'notes',
    )
    expect(matchProject({ products: ['pro'], tag: '', app: 'app_photos' }, rules)).toBe('photos')
    // A product rule is narrower than an app, so it wins.
    expect(matchProject({ products: ['launch_offer'], tag: '', app: 'app_ios' }, rules)).toBe(
      'promo',
    )
    expect(matchProject({ products: ['pro'], tag: '', app: 'app_other' }, rules)).toBeNull()
    expect(matchProject({ products: ['pro'], tag: '' }, rules)).toBeNull()
  })
})

describe('stripe', () => {
  const charge = {
    id: 'ch_1',
    amount: 8400,
    amount_refunded: 0,
    currency: 'usd',
    status: 'succeeded',
    refunded: false,
    created: 1_764_300_000,
    customer: 'cus_1',
    payment_method_details: { type: 'card' },
    balance_transaction: { fee: 274 },
    invoice: {
      id: 'in_1',
      subscription: 'sub_1',
      lines: { data: [{ price: { product: 'prod_a' } }] },
    },
    metadata: { product: 'acme-shop' },
  }
  const failed = {
    ...charge,
    id: 'ch_2',
    status: 'failed',
    failure_code: 'card_declined',
    invoice: null,
    balance_transaction: null,
  }
  const subscription = {
    id: 'sub_1',
    status: 'active',
    customer: 'cus_1',
    start_date: 1_760_000_000,
    canceled_at: null,
    items: {
      data: [
        {
          quantity: 2,
          price: {
            unit_amount: 1500,
            currency: 'usd',
            product: 'prod_a',
            recurring: { interval: 'month', interval_count: 1 },
          },
        },
        {
          quantity: 1,
          price: {
            unit_amount: 12000,
            currency: 'usd',
            product: 'prod_b',
            recurring: { interval: 'year', interval_count: 1 },
          },
        },
      ],
    },
  }

  it('reads charges page by page with the pinned version', async () => {
    let page = 0
    const { fetch, calls } = fakeFetch({
      '/v1/charges': () =>
        page++ === 0 ? { data: [charge], has_more: true } : { data: [failed], has_more: false },
    })
    const payments = await collect(
      stripe.payments({ key: 'rk_test_1' }, { fetch }, new Date(1_764_000_000_000)),
    )
    expect(payments).toHaveLength(2)
    expect(payments[0]).toMatchObject({
      id: 'ch_1',
      status: 'paid',
      amount: 8400,
      fee: 274,
      currency: 'USD',
      method: 'card',
      subscriptionId: 'sub_1',
      products: ['prod_a'],
      tag: 'acme-shop',
    })
    expect(payments[1]).toMatchObject({ status: 'failed', failure: 'card_declined', fee: null })
    expect(calls[0]?.headers['stripe-version']).toBe('2024-06-20')
    expect(calls[0]?.url).toContain('created[gte]=1764000000')
    expect(calls[1]?.url).toContain('starting_after=ch_1')
  })

  it('turns subscriptions into MRR', async () => {
    const { fetch } = fakeFetch({
      '/v1/subscriptions': {
        data: [
          subscription,
          { ...subscription, id: 'sub_2', status: 'incomplete' },
          {
            ...subscription,
            id: 'sub_3',
            status: 'canceled',
            canceled_at: 1_764_000_000,
            ended_at: 1_764_100_000,
            cancellation_details: { reason: 'payment_failed' },
          },
        ],
        has_more: false,
      },
    })
    const subs = await collect(stripe.subscriptions({ key: 'rk_test_1' }, { fetch }))
    expect(subs.map((s) => s.id)).toEqual(['sub_1', 'sub_3'])
    expect(subs[0]).toMatchObject({
      mrr: 4000,
      currency: 'USD',
      status: 'active',
      canceledAt: null,
    })
    expect(subs[1]?.canceledAt?.getTime()).toBe(1_764_100_000_000)
    expect(subs[1]?.endReason).toBe('involuntary')
    expect(subs[0]?.endReason).toBeUndefined()
  })

  it('refuses a secret key', async () => {
    const { fetch } = fakeFetch({})
    expect((await stripe.check({ key: 'sk_live_1' }, { fetch })).ok).toBe(false)
  })

  it('checks the webhook signature and reads the charge again', async () => {
    const body = JSON.stringify({ type: 'charge.succeeded', data: { object: { id: 'ch_1' } } })
    const now = new Date(1_764_300_000_000)
    const t = Math.floor(now.getTime() / 1000)
    const signature = `t=${t},v1=${hmacHex('whsec_1', `${t}.${body}`)}`
    const { fetch, calls } = fakeFetch({ '/v1/charges/ch_1': charge })
    const result = await stripe.webhook(
      { body, headers: new Headers({ 'stripe-signature': signature }), received: now },
      { key: 'rk_test_1', webhookSecret: 'whsec_1' },
      { fetch },
    )
    expect(result.payments[0]?.id).toBe('ch_1')
    expect(calls[0]?.url).toContain('expand[]=invoice')
    await expect(
      stripe.webhook(
        {
          body: `${body} `,
          headers: new Headers({ 'stripe-signature': signature }),
          received: now,
        },
        { key: 'rk_test_1', webhookSecret: 'whsec_1' },
        { fetch },
      ),
    ).rejects.toBeInstanceOf(WebhookSignatureError)
    await expect(
      stripe.webhook(
        {
          body,
          headers: new Headers({ 'stripe-signature': signature }),
          received: new Date(now.getTime() + 600_000),
        },
        { key: 'rk_test_1', webhookSecret: 'whsec_1' },
        { fetch },
      ),
    ).rejects.toThrow('too old')
  })

  it('counts a chargeback open or lost as money taken back, and a won one as paid', async () => {
    const disputed = { ...charge, id: 'ch_9', disputed: true }
    const disputes: Record<string, string> = { ch_9: 'needs_response' }
    const { fetch } = fakeFetch({
      '/v1/charges': { data: [disputed], has_more: false },
      '/v1/disputes': (url: URL) => ({
        data: [{ charge: url.searchParams.get('charge'), amount: 8400, status: disputes.ch_9 }],
        has_more: false,
      }),
    })
    const read = async () =>
      (await collect(stripe.payments({ key: 'rk_test_1' }, { fetch }, new Date(0))))[0]
    expect(await read()).toMatchObject({ status: 'refunded', refunded: 8400, dispute: 'open' })
    disputes.ch_9 = 'lost'
    expect(await read()).toMatchObject({ status: 'refunded', refunded: 8400, dispute: 'lost' })
    disputes.ch_9 = 'won'
    expect(await read()).toMatchObject({ status: 'paid', refunded: 0, dispute: 'won' })
    // A charge never disputed asks nothing more.
    const plain = fakeFetch({ '/v1/charges': { data: [charge], has_more: false } })
    const [one] = await collect(stripe.payments({ key: 'rk_test_1' }, plain, new Date(0)))
    expect(one?.dispute).toBeUndefined()
    expect(plain.calls).toHaveLength(1)
  })

  it('treats a dispute it cannot read (an older key) as open', async () => {
    const { fetch } = fakeFetch({
      '/v1/charges': {
        data: [{ ...charge, disputed: true, amount_refunded: 1000 }],
        has_more: false,
      },
    })
    const [one] = await collect(stripe.payments({ key: 'rk_test_1' }, { fetch }, new Date(0)))
    expect(one).toMatchObject({ status: 'refunded', refunded: 8400, dispute: 'open' })
  })

  it('reads the charge of a dispute event with its state', async () => {
    const body = JSON.stringify({
      type: 'charge.dispute.closed',
      data: { object: { id: 'dp_1', charge: 'ch_1', amount: 3000, status: 'lost' } },
    })
    const now = new Date(1_764_300_000_000)
    const t = Math.floor(now.getTime() / 1000)
    const signature = `t=${t},v1=${hmacHex('whsec_1', `${t}.${body}`)}`
    const { fetch } = fakeFetch({ '/v1/charges/ch_1': { ...charge, disputed: true } })
    const result = await stripe.webhook(
      { body, headers: new Headers({ 'stripe-signature': signature }), received: now },
      { key: 'rk_test_1', webhookSecret: 'whsec_1' },
      { fetch },
    )
    // A partial chargeback: 30.00 of 84.00 went back.
    expect(result.payments[0]).toMatchObject({
      id: 'ch_1',
      status: 'paid',
      refunded: 3000,
      dispute: 'lost',
    })
  })

  it('keeps when a trial ends', async () => {
    const { fetch } = fakeFetch({
      '/v1/subscriptions': {
        data: [
          { ...subscription, status: 'trialing', trial_end: 1_765_000_000 },
          { ...subscription, id: 'sub_4', trial_end: null },
        ],
        has_more: false,
      },
    })
    const subs = await collect(stripe.subscriptions({ key: 'rk_test_1' }, { fetch }))
    expect(subs[0]).toMatchObject({ status: 'trialing', trialEnd: new Date(1_765_000_000_000) })
    expect(subs[1]?.trialEnd).toBeNull()
  })
})

describe('asaas', () => {
  const payment = {
    id: 'pay_1',
    customer: 'cus_1',
    subscription: 'sub_1',
    value: 129.9,
    netValue: 127.91,
    billingType: 'PIX',
    status: 'RECEIVED',
    dateCreated: '2026-11-27',
    paymentDate: '2026-11-27',
    externalReference: 'acme-shop',
  }

  it('adds its webhook with the key, and updates the one with the same URL instead of adding twice', async () => {
    const input = {
      url: 'https://octa.example.test/hooks/asaas/abc',
      token: 'x'.repeat(48),
      email: 'owner@example.test',
      name: 'Octadash · Main',
    }
    const sent: { method: string; path: string; body: Record<string, unknown> }[] = []
    const record = (id: string) => (url: URL, init?: RequestInit) => {
      sent.push({
        method: init?.method ?? 'GET',
        path: url.pathname,
        body: JSON.parse(String(init?.body ?? '{}')),
      })
      return { id }
    }
    const first = fakeFetch({
      '/v3/webhooks': (url: URL, init?: RequestInit) =>
        init?.method === 'POST' ? record('wh_new')(url, init) : { data: [] },
    })
    expect(await asaas.createWebhook?.({ key: '$aact_prod_1' }, input, first)).toEqual({
      id: 'wh_new',
    })
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: '/v3/webhooks',
      body: { url: input.url, authToken: input.token, email: input.email, enabled: true },
    })
    expect(sent[0]?.body.events).toContain('PAYMENT_RECEIVED')
    expect(sent[0]?.body.events).toContain('SUBSCRIPTION_DELETED')

    const again = fakeFetch({
      '/v3/webhooks': { data: [{ id: 'wh_old', url: input.url }] },
      '/v3/webhooks/wh_old': record('wh_old'),
    })
    expect(await asaas.createWebhook?.({ key: '$aact_prod_1' }, input, again)).toEqual({
      id: 'wh_old',
    })
    expect(sent[1]).toMatchObject({ method: 'PUT', path: '/v3/webhooks/wh_old' })
  })

  it('picks sandbox or production by the key', async () => {
    const { fetch, calls } = fakeFetch({ '/v3/payments': { data: [payment], hasMore: false } })
    const payments = await collect(
      asaas.payments({ key: '$aact_hmlg_1' }, { fetch }, new Date('2026-11-01T12:00:00Z')),
    )
    expect(calls[0]?.url).toContain('https://api-sandbox.asaas.com/v3/payments')
    expect(calls[0]?.url).toContain('dateCreated%5Bge%5D=2026-11-01')
    expect(calls[0]?.headers.access_token).toBe('$aact_hmlg_1')
    expect(payments[0]).toMatchObject({
      status: 'paid',
      amount: 12990,
      fee: 199,
      currency: 'BRL',
      method: 'pix',
      tag: 'acme-shop',
    })
    expect(payments[0]?.at.toISOString()).toBe('2026-11-27T15:00:00.000Z')
  })

  it('turns cycles into MRR and marks ended subscriptions', () => {
    const seen = new Date('2026-11-28T00:00:00Z')
    return collect(
      asaas.subscriptions(
        { key: '$aact_prod_1' },
        {
          fetch: fakeFetch({
            '/v3/subscriptions': {
              data: [
                {
                  id: 'sub_1',
                  customer: 'c',
                  value: 360,
                  cycle: 'YEARLY',
                  status: 'ACTIVE',
                  dateCreated: '2026-01-10',
                },
                {
                  id: 'sub_2',
                  customer: 'c',
                  value: 30,
                  cycle: 'MONTHLY',
                  status: 'INACTIVE',
                  dateCreated: '2026-01-10',
                },
              ],
              hasMore: false,
            },
          }).fetch,
        },
      ),
    ).then((subs) => {
      expect(subs[0]).toMatchObject({ mrr: 3000, status: 'active', canceledAt: null })
      expect(subs[1]?.status).toBe('canceled')
      expect(subs[1]?.canceledAt?.getTime()).toBeGreaterThanOrEqual(seen.getTime())
    })
  })

  it('checks the access token and reads a refused card', async () => {
    const body = JSON.stringify({
      event: 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED',
      dateCreated: '2026-11-28 10:15:00',
      payment: {
        ...payment,
        billingType: 'CREDIT_CARD',
        status: 'PENDING',
        dateCreated: '2026-11-28',
        paymentDate: null,
      },
    })
    const { fetch } = fakeFetch({})
    const result = await asaas.webhook(
      { body, headers: new Headers({ 'asaas-access-token': 'tok' }), received: new Date() },
      { key: '$aact_prod_1', webhookSecret: 'tok' },
      { fetch },
    )
    expect(result.payments[0]).toMatchObject({ status: 'failed', method: 'card' })
    expect(result.payments[0]?.at.toISOString()).toBe('2026-11-28T13:15:00.000Z')
    await expect(
      asaas.webhook(
        { body, headers: new Headers({ 'asaas-access-token': 'other' }), received: new Date() },
        { key: '$aact_prod_1', webhookSecret: 'tok' },
        { fetch },
      ),
    ).rejects.toBeInstanceOf(WebhookSignatureError)
  })
})

describe('paddle', () => {
  const transaction = {
    id: 'txn_1',
    status: 'completed',
    customer_id: 'ctm_1',
    subscription_id: 'sub_1',
    currency_code: 'USD',
    created_at: '2026-11-28T01:09:00Z',
    billed_at: '2026-11-28T01:09:05Z',
    custom_data: { product: 'acme-app' },
    items: [{ quantity: 1, price: { product_id: 'pro_1' } }],
    details: { totals: { total: '2900', fee: '195' } },
    payments: [{ status: 'captured', method_details: { type: 'card' } }],
  }

  it('follows pagination and reads totals in minor units', async () => {
    let page = 0
    const { fetch, calls } = fakeFetch({
      '/transactions': () =>
        page++ === 0
          ? {
              data: [transaction],
              meta: {
                pagination: {
                  has_more: true,
                  next: 'https://sandbox-api.paddle.com/transactions?after=txn_1',
                },
              },
            }
          : {
              data: [
                {
                  ...transaction,
                  id: 'txn_2',
                  status: 'past_due',
                  payments: [{ status: 'error', error_code: 'declined' }],
                },
                { ...transaction, id: 'txn_3', status: 'draft' },
              ],
              meta: { pagination: { has_more: false } },
            },
    })
    const payments = await collect(
      paddle.payments({ key: 'pdl_sdbx_apikey_1' }, { fetch }, new Date('2026-11-01T00:00:00Z')),
    )
    expect(calls[0]?.url).toContain('https://sandbox-api.paddle.com/transactions')
    expect(calls[1]?.url).toContain('after=txn_1')
    expect(payments.map((p) => p.id)).toEqual(['txn_1', 'txn_2'])
    expect(payments[0]).toMatchObject({
      status: 'paid',
      amount: 2900,
      fee: 195,
      tag: 'acme-app',
      products: ['pro_1'],
    })
    expect(payments[1]).toMatchObject({ status: 'failed', failure: 'declined' })
  })

  it('checks the webhook signature', async () => {
    const body = JSON.stringify({
      event_type: 'subscription.canceled',
      data: {
        id: 'sub_1',
        status: 'canceled',
        customer_id: 'ctm_1',
        currency_code: 'USD',
        started_at: '2026-01-01T00:00:00Z',
        created_at: '2026-01-01T00:00:00Z',
        canceled_at: '2026-11-28T00:00:00Z',
        items: [
          {
            quantity: 1,
            price: {
              product_id: 'pro_1',
              unit_price: { amount: '2900', currency_code: 'USD' },
              billing_cycle: { interval: 'month', frequency: 1 },
            },
          },
        ],
      },
    })
    const now = new Date('2026-11-28T00:00:10Z')
    const ts = Math.floor(now.getTime() / 1000)
    const signature = `ts=${ts};h1=${hmacHex('pdl_ntfset_1', `${ts}:${body}`)}`
    const result = await paddle.webhook(
      { body, headers: new Headers({ 'paddle-signature': signature }), received: now },
      { key: 'pdl_live_apikey_1', webhookSecret: 'pdl_ntfset_1' },
      { fetch: fakeFetch({}).fetch },
    )
    expect(result.subscriptions[0]).toMatchObject({ status: 'canceled', mrr: 2900 })
    await expect(
      paddle.webhook(
        { body, headers: new Headers({ 'paddle-signature': `ts=${ts};h1=00` }), received: now },
        { key: 'pdl_live_apikey_1', webhookSecret: 'pdl_ntfset_1' },
        { fetch: fakeFetch({}).fetch },
      ),
    ).rejects.toBeInstanceOf(WebhookSignatureError)
  })
})

describe('chargebacks and trials', () => {
  it('marks an Asaas chargeback, still counted as given back until it is reversed', () => {
    const base = {
      id: 'pay_1',
      customer: 'cus_1',
      value: 129.9,
      billingType: 'CREDIT_CARD',
      dateCreated: '2026-11-27',
    }
    expect(asaasPayment({ ...base, status: 'CHARGEBACK_REQUESTED' })).toMatchObject({
      status: 'refunded',
      refunded: 12990,
      dispute: 'open',
    })
    expect(asaasPayment({ ...base, status: 'AWAITING_CHARGEBACK_REVERSAL' })).toMatchObject({
      status: 'refunded',
      dispute: 'won',
    })
    expect(asaasPayment({ ...base, status: 'RECEIVED' }).dispute).toBeUndefined()
  })

  it('keeps the tax customers paid apart: Paddle totals and Stripe invoices, old and new', async () => {
    const { paddlePayment } = await import('./paddle')
    const { stripePayment } = await import('./stripe')
    const t = {
      id: 'txn_1',
      status: 'completed',
      customer_id: 'ctm_1',
      subscription_id: null,
      currency_code: 'EUR',
      created_at: '2026-11-27T10:00:00Z',
      items: [],
      details: { totals: { total: '1210', fee: '110', tax: '210' } },
    }
    expect(paddlePayment(t as never)).toMatchObject({ amount: 1210, tax: 210, fee: 110 })
    expect(paddlePayment({ ...t, details: { totals: { total: '1000' } } } as never)?.tax).toBeNull()
    const charge = {
      id: 'ch_1',
      amount: 1190,
      amount_refunded: 0,
      status: 'succeeded',
      currency: 'eur',
      created: 1_795_000_000,
    }
    const withInvoice = (invoice: unknown) => stripePayment({ ...charge, invoice } as never)
    expect(withInvoice({ id: 'in_1', tax: 190 }).tax).toBe(190)
    expect(withInvoice({ id: 'in_1', total_taxes: [{ amount: 100 }, { amount: 90 }] }).tax).toBe(
      190,
    )
    // Never more than the charge, and nothing said without an invoice.
    expect(withInvoice({ id: 'in_1', tax: 5000 }).tax).toBe(1190)
    expect(withInvoice({ id: 'in_1' }).tax).toBeNull()
    expect(stripePayment(charge as never).tax).toBeNull()
  })

  it('reads a Paddle trial from its items', () => {
    const sub = {
      id: 'sub_1',
      status: 'trialing',
      customer_id: 'ctm_1',
      currency_code: 'USD',
      started_at: '2026-11-01T00:00:00Z',
      created_at: '2026-11-01T00:00:00Z',
      canceled_at: null,
      items: [
        {
          quantity: 1,
          price: { product_id: 'pro_1', unit_price: { amount: '2900' } },
          trial_dates: { starts_at: '2026-11-01T00:00:00Z', ends_at: '2026-11-15T00:00:00Z' },
        },
      ],
    }
    expect(paddleSubscription(sub as never).trialEnd).toEqual(new Date('2026-11-15T00:00:00Z'))
    expect(
      paddleSubscription({ ...sub, items: [{ ...sub.items[0], trial_dates: null }] } as never)
        .trialEnd,
    ).toBeNull()
  })
})

describe('plans, countries and cancellation reasons', () => {
  it('reads a Stripe charge country from the billing address, else the card', async () => {
    const charge = {
      id: 'ch_1',
      amount: 1000,
      amount_refunded: 0,
      currency: 'usd',
      status: 'succeeded' as const,
      refunded: false,
      created: 1_764_000_000,
      customer: 'cus_1',
    }
    const { stripePayment } = await import('./stripe')
    expect(
      stripePayment({
        ...charge,
        billing_details: { address: { country: 'pt' } },
        payment_method_details: { type: 'card', card: { country: 'US' } },
      }).country,
    ).toBe('PT')
    expect(
      stripePayment({
        ...charge,
        payment_method_details: { type: 'card', card: { country: 'US' } },
      }).country,
    ).toBe('US')
    expect(stripePayment(charge).country).toBeUndefined()
  })

  it('reads why a Stripe subscription was canceled', async () => {
    const { stripeSubscription } = await import('./stripe')
    const sub = {
      id: 'sub_1',
      status: 'canceled',
      customer: 'cus_1',
      start_date: 1_764_000_000,
      canceled_at: 1_765_000_000,
      items: { data: [{ price: { unit_amount: 1000, currency: 'usd', product: 'prod_1' } }] },
    }
    expect(
      stripeSubscription({
        ...sub,
        cancellation_details: { reason: 'cancellation_requested', feedback: 'too_expensive' },
      }),
    ).toMatchObject({ endReason: 'voluntary', cancelReason: 'too_expensive' })
    expect(
      stripeSubscription({ ...sub, cancellation_details: { reason: 'payment_failed' } }),
    ).toMatchObject({ endReason: 'involuntary', cancelReason: 'payment_failed' })
    expect(stripeSubscription(sub)?.cancelReason).toBeUndefined()
  })

  it('reads a Paddle country from the address it includes', async () => {
    const { paddlePayment } = await import('./paddle')
    const t = {
      id: 'txn_1',
      status: 'completed',
      customer_id: 'ctm_1',
      subscription_id: null,
      currency_code: 'EUR',
      created_at: '2026-11-20T00:00:00Z',
      items: [{ quantity: 1, price: { product_id: 'pro_1' } }],
    }
    expect(paddlePayment({ ...t, address: { country_code: 'de' } })?.country).toBe('DE')
    expect(paddlePayment(t)?.country).toBeUndefined()
  })

  it('counts Asaas in Brazil and takes the subscription description as its plan', async () => {
    const { asaasSubscription } = await import('./asaas')
    expect(
      asaasPayment({
        id: 'pay_1',
        customer: 'cus_1',
        value: 10,
        billingType: 'PIX',
        status: 'RECEIVED',
        dateCreated: '2026-11-27',
      }).country,
    ).toBe('BR')
    const sub = {
      id: 'sub_1',
      customer: 'cus_1',
      value: 29.9,
      cycle: 'MONTHLY',
      status: 'ACTIVE',
      dateCreated: '2026-11-01',
    }
    expect(asaasSubscription({ ...sub, description: ' Plano Pro ' }, new Date()).plan).toBe(
      'Plano Pro',
    )
    expect(asaasSubscription(sub, new Date()).plan).toBeUndefined()
  })
})

describe('balance', () => {
  it('reads what Stripe holds, available and pending', async () => {
    const { fetch } = fakeFetch({
      '/v1/balance': {
        available: [{ amount: 12345, currency: 'brl' }],
        pending: [
          { amount: 500, currency: 'brl' },
          { amount: 99, currency: 'usd' },
        ],
      },
    })
    expect(await stripe.balance?.({ key: 'rk_live_1' }, { fetch })).toEqual({
      available: [{ currency: 'BRL', amount: 12345 }],
      incoming: [
        { currency: 'BRL', amount: 500 },
        { currency: 'USD', amount: 99 },
      ],
    })
  })

  it('reads the Asaas balance and the card payments waiting to be credited', async () => {
    const { fetch, calls } = fakeFetch({
      '/v3/finance/balance': { balance: 1520.37 },
      '/v3/finance/payment/statistics': { quantity: 3, value: 300, netValue: 288.03 },
    })
    expect(await asaas.balance?.({ key: '$aact_prod_1' }, { fetch })).toEqual({
      available: [{ currency: 'BRL', amount: 152037 }],
      incoming: [{ currency: 'BRL', amount: 28803, count: 3 }],
    })
    expect(calls.some((c) => c.url.includes('status=CONFIRMED'))).toBe(true)
  })
})
