import { describe, expect, it } from 'vitest'
import { revenuecat, WebhookSignatureError } from './index'
import { periodOf, type RevenueCatEvent, revenueCatEvent } from './revenuecat'

const DAY = 86_400_000
const T = Date.parse('2026-11-20T10:00:00Z')

const event = (over: Partial<RevenueCatEvent>): RevenueCatEvent => ({
  id: 'evt_1',
  type: 'INITIAL_PURCHASE',
  app_user_id: 'user_1',
  original_app_user_id: 'user_1',
  product_id: 'pro_monthly',
  period_type: 'NORMAL',
  purchased_at_ms: T,
  expiration_at_ms: T + 30 * DAY,
  event_timestamp_ms: T + 1000,
  environment: 'PRODUCTION',
  store: 'APP_STORE',
  currency: 'BRL',
  price_in_purchased_currency: 19.9,
  commission_percentage: 0.15,
  transaction_id: 'tx_1',
  original_transaction_id: 'tx_1',
  app_id: 'app_ios',
  ...over,
})

const hook = (body: unknown, authorization?: string) => ({
  body: JSON.stringify(body),
  headers: new Headers(authorization ? { authorization } : {}),
  received: new Date(T),
})

describe('revenuecat', () => {
  it('reads the period of a purchase', () => {
    expect(periodOf(T, T + 7 * DAY)).toEqual({ interval: 'week', count: 1 })
    expect(periodOf(T, T + 31 * DAY)).toEqual({ interval: 'month', count: 1 })
    expect(periodOf(T, T + 91 * DAY)).toEqual({ interval: 'month', count: 3 })
    expect(periodOf(T, T + 365 * DAY)).toEqual({ interval: 'year', count: 1 })
  })

  it('turns a purchase into a payment with the store commission and a subscription', () => {
    const r = revenueCatEvent(event({}))
    expect(r.payments).toEqual([
      {
        id: 'tx_1',
        status: 'paid',
        amount: 1990,
        refunded: 0,
        fee: 299,
        tax: null,
        currency: 'BRL',
        method: 'app_store',
        customer: 'user_1',
        subscriptionId: 'tx_1',
        at: new Date(T),
        failure: '',
        products: ['pro_monthly'],
        tag: '',
        app: 'app_ios',
      },
    ])
    expect(r.subscriptions).toEqual([
      {
        id: 'tx_1',
        status: 'active',
        mrr: 1990,
        currency: 'BRL',
        customer: 'user_1',
        startedAt: new Date(T),
        canceledAt: null,
        store: 'app_store',
        products: ['pro_monthly'],
        tag: '',
        app: 'app_ios',
      },
    ])
  })

  it('keeps the store tax out of revenue and MRR', () => {
    const r = revenueCatEvent(event({ tax_percentage: 0.1 }))
    expect(r.payments[0]).toMatchObject({ amount: 1990, tax: 199, fee: 299 })
    expect(r.subscriptions[0]?.mrr).toBe(1791)
    // A share out of range is not believed.
    expect(revenueCatEvent(event({ tax_percentage: 1.5 })).payments[0]?.tax).toBeNull()
  })

  it('reads a yearly plan as its price per month and the plan without its suffix', () => {
    const r = revenueCatEvent(
      event({
        product_id: 'pro:p1y',
        expiration_at_ms: T + 365 * DAY,
        price_in_purchased_currency: 199.9,
        subscriber_attributes: { product: { value: 'notes' } },
      }),
    )
    expect(r.subscriptions[0]).toMatchObject({
      mrr: 1666,
      products: ['pro:p1y', 'pro'],
      tag: 'notes',
    })
  })

  it('starts a trial without money and dates an early App Store renewal by its charge', () => {
    const trial = revenueCatEvent(event({ period_type: 'TRIAL', price_in_purchased_currency: 0 }))
    expect(trial.payments).toEqual([])
    expect(trial.subscriptions[0]).toMatchObject({
      status: 'trialing',
      mrr: null,
      trialEnd: new Date(T + 30 * DAY),
    })
    const renewal = revenueCatEvent(
      event({ type: 'RENEWAL', transaction_id: 'tx_2', event_timestamp_ms: T - 3_600_000 }),
    )
    expect(renewal.payments[0]).toMatchObject({ id: 'tx_2', at: new Date(T - 3_600_000) })
    // A renewal does not say the trial: the one kept stays.
    expect(renewal.subscriptions[0]).not.toHaveProperty('trialEnd')
  })

  it('counts a one-off purchase with no subscription', () => {
    const r = revenueCatEvent(
      event({ type: 'NON_RENEWING_PURCHASE', product_id: 'credits_100', expiration_at_ms: null }),
    )
    expect(r.payments[0]).toMatchObject({ subscriptionId: '', amount: 1990 })
    expect(r.subscriptions).toEqual([])
  })

  it('reads refunds, failed charges and the end, keeping the price when not said', () => {
    const refund = revenueCatEvent(
      event({
        type: 'CANCELLATION',
        cancel_reason: 'CUSTOMER_SUPPORT',
        price_in_purchased_currency: -19.9,
      }),
    )
    expect(refund.payments[0]).toMatchObject({
      id: 'tx_1',
      status: 'refunded',
      amount: 1990,
      refunded: 1990,
    })
    expect(refund.subscriptions).toEqual([])
    // Turning off renewal changes nothing until the period ends.
    expect(revenueCatEvent(event({ type: 'CANCELLATION', cancel_reason: 'UNSUBSCRIBE' }))).toEqual({
      payments: [],
      subscriptions: [],
    })
    const failed = revenueCatEvent(event({ type: 'BILLING_ISSUE', id: 'evt_9' }))
    expect(failed.payments[0]).toMatchObject({
      id: 'evt_9',
      status: 'failed',
      failure: 'billing_issue',
      fee: null,
    })
    expect(failed.subscriptions[0]).toMatchObject({ status: 'past_due', mrr: null })
    const ended = revenueCatEvent(event({ type: 'EXPIRATION', price_in_purchased_currency: null }))
    expect(ended.subscriptions[0]).toMatchObject({
      status: 'canceled',
      mrr: null,
      canceledAt: new Date(T + 30 * DAY),
    })
    expect(ended.subscriptions[0]?.endReason).toBeUndefined()
    const lapsed = (expiration_reason: string) =>
      revenueCatEvent(event({ type: 'EXPIRATION', expiration_reason })).subscriptions[0]?.endReason
    expect(lapsed('BILLING_ERROR')).toBe('involuntary')
    expect(lapsed('UNSUBSCRIBE')).toBe('voluntary')
    expect(lapsed('UNKNOWN')).toBeUndefined()
  })

  it('keeps the store, the country and why a subscription expired', () => {
    const bought = revenueCatEvent(event({ country_code: 'pt' }))
    expect(bought.payments[0]?.country).toBe('PT')
    expect(bought.subscriptions[0]?.store).toBe('app_store')
    const ended = revenueCatEvent(
      event({ type: 'EXPIRATION', expiration_reason: 'PRICE_INCREASE' }),
    )
    expect(ended.subscriptions[0]).toMatchObject({
      endReason: 'voluntary',
      cancelReason: 'price_increase',
    })
  })

  it('leaves sandbox purchases and other events out', () => {
    expect(revenueCatEvent(event({ environment: 'SANDBOX' }))).toEqual({
      payments: [],
      subscriptions: [],
    })
    expect(revenueCatEvent(event({ type: 'TRANSFER' }))).toEqual({
      payments: [],
      subscriptions: [],
    })
  })

  it('takes a webhook only with the token, and asks RevenueCat when a renewal started', async () => {
    const config = { key: 'sk_test', webhookSecret: 'a'.repeat(32) }
    const calls: string[] = []
    const fetch = (async (url: string) => {
      calls.push(String(url))
      if (String(url).endsWith('/projects?limit=2'))
        return Response.json({ items: [{ id: 'proj1' }] })
      return Response.json({
        items: [{ store_subscription_identifier: 'tx_1', starts_at: T - 90 * DAY }],
      })
    }) as never
    const body = { api_version: '1.0', event: event({ type: 'RENEWAL', transaction_id: 'tx_4' }) }
    await expect(revenuecat.webhook(hook(body), config, { fetch })).rejects.toBeInstanceOf(
      WebhookSignatureError,
    )
    await expect(revenuecat.webhook(hook(body, 'wrong'), config, { fetch })).rejects.toBeInstanceOf(
      WebhookSignatureError,
    )
    const r = await revenuecat.webhook(hook(body, `Bearer ${'a'.repeat(32)}`), config, { fetch })
    expect(r.subscriptions[0]?.startedAt).toEqual(new Date(T - 90 * DAY))
    expect(r).toMatchObject({ eventId: 'evt_1', facts: { startedAt: T - 90 * DAY } })
    expect(calls.at(-1)).toBe(
      'https://api.revenuecat.com/v2/projects/proj1/customers/user_1/subscriptions?limit=100',
    )
    // When RevenueCat cannot answer, the period's start stays.
    const down = (async () => new Response('{}', { status: 500 })) as never
    const other = { ...config, key: 'sk_other' }
    const kept = await revenuecat.webhook(hook(body, 'a'.repeat(32)), other, { fetch: down })
    expect(kept.subscriptions[0]?.startedAt).toEqual(new Date(T))
  })

  it('checks the key and lists products by their store id', async () => {
    const fetch = (async (url: string) => {
      const u = String(url)
      if (u.endsWith('/projects?limit=2')) return Response.json({ items: [{ id: 'proj2' }] })
      if (u.includes('starting_after'))
        return Response.json({ items: [{ store_identifier: 'credits_100', display_name: null }] })
      return Response.json({
        items: [{ store_identifier: 'pro_monthly', display_name: 'Pro monthly' }],
        next_page: '/v2/projects/proj2/products?limit=100&starting_after=prod1',
      })
    }) as never
    const config = { key: 'sk_products' }
    expect(await revenuecat.check(config, { fetch })).toEqual({ ok: true })
    expect(await revenuecat.products(config, { fetch })).toEqual([
      { id: 'pro_monthly', name: 'Pro monthly' },
      { id: 'credits_100', name: 'credits_100' },
    ])
    const refused = (async () =>
      Response.json({ message: 'Invalid API key' }, { status: 401 })) as never
    expect(await revenuecat.check({ key: 'sk_bad' }, { fetch: refused })).toMatchObject({
      ok: false,
    })
  })

  it('lists the apps of the project with their store and id there', async () => {
    const fetch = (async (url: string) => {
      const u = String(url)
      if (u.endsWith('/projects?limit=2')) return Response.json({ items: [{ id: 'proj3' }] })
      if (u.endsWith('/projects/proj3/apps?limit=100'))
        return Response.json({
          items: [
            {
              id: 'app_ios',
              name: 'Example',
              type: 'app_store',
              app_store: { bundle_id: 'com.example.app' },
            },
            {
              id: 'app_android',
              name: 'Example',
              type: 'play_store',
              play_store: { package_name: 'com.example.app' },
            },
            { id: 'app_test', name: 'Test Store', type: 'test_store' },
          ],
        })
      return Response.json({ message: 'not found' }, { status: 404 })
    }) as never
    expect(await revenuecat.apps?.({ key: 'sk_apps' }, { fetch })).toEqual([
      {
        id: 'app_ios',
        name: 'Example (App Store, com.example.app)',
        appleBundleId: 'com.example.app',
      },
      { id: 'app_android', name: 'Example (Google Play, com.example.app)' },
      { id: 'app_test', name: 'Test Store (Test Store)' },
    ])
  })
})

describe('revenuecat replay', () => {
  it('reads a kept webhook again with the start it learned, without calls', () => {
    const body = JSON.stringify({ event: event({ type: 'RENEWAL', id: 'evt_7' }) })
    const r = revenuecat.replay?.(body, { startedAt: T - 60 * DAY })
    expect(r?.eventId).toBe('evt_7')
    expect(r?.subscriptions[0]?.startedAt).toEqual(new Date(T - 60 * DAY))
    expect(revenuecat.replay?.(body, {})?.subscriptions[0]?.startedAt).toEqual(new Date(T))
  })
})
