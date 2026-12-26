import { createHash } from 'node:crypto'
import type { IntegrationContext } from '../types'
import { getJson, perMonth, sameText, toMinor } from './shared'
import {
  type GatewayProduct,
  type MoneyConfig,
  type MoneyGateway,
  type MoneyPayment,
  type MoneySubscription,
  type WebhookResult,
  WebhookSignatureError,
} from './types'

/**
 * RevenueCat: the purchases of apps on the App Store, Google Play and the
 * other stores RevenueCat reads. Its API lists customers but no payments, so
 * Money gets them from the webhook as they happen (`webhookOnly`); the
 * read-only key checks the account, lists its products for "Only these
 * products" and finds when a subscription started. Sandbox purchases are not
 * money and are left out, but they still mark the webhook as received.
 */

const API = 'https://api.revenuecat.com/v2'

/** One webhook event, the fields Money reads (all optional: RevenueCat leaves many out). */
export interface RevenueCatEvent {
  id: string
  type: string
  app_user_id?: string | null
  original_app_user_id?: string | null
  product_id?: string | null
  period_type?: string | null
  purchased_at_ms?: number | null
  expiration_at_ms?: number | null
  event_timestamp_ms?: number | null
  environment?: string | null
  store?: string | null
  currency?: string | null
  price_in_purchased_currency?: number | null
  commission_percentage?: number | null
  /** The share of the price the store estimates went to taxes (VAT, sales tax), 0 to 1. */
  tax_percentage?: number | null
  transaction_id?: string | null
  original_transaction_id?: string | null
  cancel_reason?: string | null
  expiration_reason?: string | null
  /** The store account's country, ISO 3166 (US, BR). */
  country_code?: string | null
  subscriber_attributes?: Record<string, { value?: string | null }> | null
  /** The dashboard app (store configuration) of the event: `app1a2b3c4`. */
  app_id?: string | null
}

interface V2List<T> {
  items: T[]
  next_page?: string | null
}

interface V2Subscription {
  store_subscription_identifier?: string | number | null
  starts_at?: number | null
}

interface V2App {
  id: string
  name?: string | null
  type?: string | null
  app_store?: { bundle_id?: string | null } | null
  mac_app_store?: { bundle_id?: string | null } | null
  play_store?: { package_name?: string | null } | null
  amazon?: { package_name?: string | null } | null
}

const STORES: Record<string, string> = {
  app_store: 'App Store',
  mac_app_store: 'Mac App Store',
  play_store: 'Google Play',
  amazon: 'Amazon',
  stripe: 'Stripe',
  rc_billing: 'Web Billing',
  roku: 'Roku',
  paddle: 'Paddle',
  galaxy: 'Galaxy Store',
  test_store: 'Test Store',
}

/** "Example (App Store, com.example.app)": the name people gave it, its store and its id there. */
function appName(a: V2App): string {
  const store = a.type ? (STORES[a.type] ?? a.type) : ''
  const storeId =
    a.app_store?.bundle_id ??
    a.mac_app_store?.bundle_id ??
    a.play_store?.package_name ??
    a.amazon?.package_name ??
    ''
  const detail = [store, storeId].filter(Boolean).join(', ')
  const name = a.name || a.id
  return detail ? `${name} (${detail})` : name
}

const headers = (config: MoneyConfig) => ({ authorization: `Bearer ${config.key}` })

const get = <T>(config: MoneyConfig, ctx: IntegrationContext, path: string) =>
  getJson<T>(
    ctx,
    path.startsWith('/v2/') ? `${API}${path.slice(3)}` : `${API}${path}`,
    headers(config),
  )

/** A secret key v2 belongs to one project; the id is asked once per key. */
const projects = new Map<string, string>()

async function projectOf(config: MoneyConfig, ctx: IntegrationContext): Promise<string> {
  const cacheKey = createHash('sha256').update(config.key).digest('hex')
  const known = projects.get(cacheKey)
  if (known) return known
  const list = await get<V2List<{ id: string }>>(config, ctx, '/projects?limit=2')
  const id = list.items[0]?.id
  if (!id) throw new Error('the key sees no project')
  projects.set(cacheKey, id)
  return id
}

/** The product as the event names it, and without a plan (`premium:p1m` is also `premium`). */
const productsOf = (productId: string | null | undefined) => {
  if (!productId) return []
  const base = productId.split(':')[0] ?? productId
  return base === productId ? [productId] : [productId, base]
}

/** One period's length as the interval `perMonth` reads. */
export function periodOf(fromMs: number, toMs: number): { interval: string; count: number } {
  const days = (toMs - fromMs) / 86_400_000
  if (days < 1.5) return { interval: 'day', count: 1 }
  if (days < 27) return { interval: 'week', count: Math.max(1, Math.round(days / 7)) }
  if (days < 330) return { interval: 'month', count: Math.max(1, Math.round(days / 30.44)) }
  return { interval: 'year', count: Math.max(1, Math.round(days / 365.25)) }
}

/** The price of the event in minor units, as a positive number; null when RevenueCat did not say. */
function priceOf(e: RevenueCatEvent): number | null {
  if (e.price_in_purchased_currency == null || !e.currency) return null
  return Math.abs(toMinor(e.price_in_purchased_currency, e.currency.toUpperCase()))
}

/** The store's tax share of the price, 0 to 1; null when RevenueCat did not say. */
function taxShare(e: RevenueCatEvent): number | null {
  const share = e.tax_percentage
  return typeof share === 'number' && share >= 0 && share < 1 ? share : null
}

function taxOf(e: RevenueCatEvent, amount: number): number | null {
  const share = taxShare(e)
  return share === null ? null : Math.round(amount * share)
}

function paymentOf(
  e: RevenueCatEvent,
  status: MoneyPayment['status'],
  amount: number,
  extra: Partial<MoneyPayment> = {},
): MoneyPayment {
  // An App Store renewal can be charged up to a day before its period starts.
  const at = Math.min(
    e.purchased_at_ms ?? e.event_timestamp_ms ?? 0,
    e.event_timestamp_ms ?? Number.POSITIVE_INFINITY,
  )
  const renews = e.type !== 'NON_RENEWING_PURCHASE'
  return {
    id: e.transaction_id || e.id,
    status,
    amount,
    refunded: 0,
    fee:
      e.commission_percentage == null || status !== 'paid'
        ? null
        : Math.round(amount * e.commission_percentage),
    // Store prices include the tax; RevenueCat says the share that went to it.
    tax: taxOf(e, amount),
    currency: (e.currency ?? '').toUpperCase(),
    method: (e.store ?? '').toLowerCase(),
    customer: e.app_user_id ?? e.original_app_user_id ?? '',
    subscriptionId: renews ? (e.original_transaction_id ?? '') : '',
    at: new Date(at),
    failure: '',
    products: productsOf(e.product_id),
    tag: e.subscriber_attributes?.product?.value ?? '',
    app: e.app_id ?? '',
    ...(e.country_code ? { country: e.country_code.toUpperCase() } : {}),
    ...extra,
  }
}

function subscriptionOf(
  e: RevenueCatEvent,
  status: MoneySubscription['status'],
  mrr: number | null,
  canceledAt: Date | null = null,
): MoneySubscription | null {
  if (!e.original_transaction_id) return null
  return {
    id: e.original_transaction_id,
    status,
    mrr,
    currency: (e.currency ?? '').toUpperCase(),
    customer: e.app_user_id ?? e.original_app_user_id ?? '',
    // The period's start; Money keeps the earliest seen, and the webhook asks
    // RevenueCat for the real start when it can.
    startedAt: new Date(e.purchased_at_ms ?? e.event_timestamp_ms ?? 0),
    canceledAt,
    // A trial period's end; other events leave the one Money kept.
    ...(e.period_type === 'TRIAL' && e.expiration_at_ms
      ? { trialEnd: new Date(e.expiration_at_ms) }
      : {}),
    ...(e.store ? { store: e.store.toLowerCase() } : {}),
    products: productsOf(e.product_id),
    tag: e.subscriber_attributes?.product?.value ?? '',
    app: e.app_id ?? '',
  }
}

/**
 * The price per month of the period this event bought, without the store's
 * tax, or null when it does not say.
 */
function mrrOf(e: RevenueCatEvent): number | null {
  const price = priceOf(e)
  if (price === null || !e.purchased_at_ms || !e.expiration_at_ms) return null
  const { interval, count } = periodOf(e.purchased_at_ms, e.expiration_at_ms)
  const tax = taxShare(e)
  return perMonth(tax === null ? price : Math.round(price * (1 - tax)), interval, count)
}

/**
 * One webhook event in Money's shape. Payments: a purchase or renewal paid,
 * a refund (CANCELLATION by customer support), a refund reversed, a failed
 * charge (BILLING_ISSUE). Subscriptions: active or trial, past due, ended
 * (EXPIRATION). A cancel without a refund changes nothing until it expires.
 * Two RENEWAL events with the same transaction (a Stripe plan change in
 * RevenueCat) keep the last one.
 */
export function revenueCatEvent(e: RevenueCatEvent): WebhookResult {
  const none: WebhookResult = { payments: [], subscriptions: [] }
  if (e.environment === 'SANDBOX') return none
  const price = priceOf(e)
  const sub = (
    status: MoneySubscription['status'],
    mrr: number | null,
    canceledAt: Date | null = null,
  ) => {
    const s = subscriptionOf(e, status, mrr, canceledAt)
    return s ? [s] : []
  }
  switch (e.type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL': {
      const trial = e.period_type === 'TRIAL'
      return {
        payments: price ? [paymentOf(e, 'paid', price)] : [],
        subscriptions: sub(trial ? 'trialing' : 'active', trial ? null : mrrOf(e)),
      }
    }
    case 'NON_RENEWING_PURCHASE':
      return { payments: price ? [paymentOf(e, 'paid', price)] : [], subscriptions: [] }
    case 'CANCELLATION':
      if (e.cancel_reason === 'CUSTOMER_SUPPORT' && price)
        return {
          payments: [paymentOf(e, 'refunded', price, { refunded: price })],
          subscriptions: [],
        }
      if (e.cancel_reason === 'BILLING_ERROR')
        return { payments: [], subscriptions: sub('past_due', null) }
      return none
    case 'REFUND_REVERSED':
      return { payments: price ? [paymentOf(e, 'paid', price)] : [], subscriptions: [] }
    case 'UNCANCELLATION':
      return { payments: [], subscriptions: sub('active', null) }
    case 'BILLING_ISSUE':
      return {
        payments: [
          paymentOf(e, 'failed', price ?? 0, {
            // One per charge that failed, not the transaction it renews.
            id: e.id,
            failure: 'billing_issue',
          }),
        ],
        subscriptions: sub('past_due', null),
      }
    case 'EXPIRATION':
      if (e.expiration_reason === 'SUBSCRIPTION_PAUSED')
        return { payments: [], subscriptions: sub('paused', null) }
      return {
        payments: [],
        subscriptions: sub(
          'canceled',
          null,
          new Date(e.expiration_at_ms ?? e.event_timestamp_ms ?? 0),
        ).map((s) => ({
          ...s,
          ...expirationReason(e.expiration_reason),
          ...(e.expiration_reason ? { cancelReason: e.expiration_reason.toLowerCase() } : {}),
        })),
      }
    default:
      return none
  }
}

/**
 * Why a subscription expired: the store could not charge it (involuntary),
 * or the customer turned renewal off, refused a price increase or asked for a
 * refund (voluntary). Other reasons say nothing.
 */
function expirationReason(reason: string | null | undefined): Pick<MoneySubscription, 'endReason'> {
  if (reason === 'BILLING_ERROR') return { endReason: 'involuntary' }
  if (reason === 'UNSUBSCRIBE' || reason === 'PRICE_INCREASE' || reason === 'CUSTOMER_SUPPORT')
    return { endReason: 'voluntary' }
  return {}
}

/** Checks the Authorization header RevenueCat sends, with or without "Bearer ". */
export function verifyRevenueCatAuthorization(header: string | null, token: string | undefined) {
  if (!token || !header) throw new WebhookSignatureError('missing Authorization')
  const sent = header.trim().replace(/^Bearer\s+/i, '')
  if (!sameText(sent, token)) throw new WebhookSignatureError()
}

/** When the subscription started, from RevenueCat; null when the key cannot say. */
async function startOf(
  config: MoneyConfig,
  ctx: IntegrationContext,
  customer: string,
  transaction: string,
): Promise<Date | null> {
  if (!config.key || !customer) return null
  try {
    const project = await projectOf(config, ctx)
    const list = await get<V2List<V2Subscription>>(
      config,
      ctx,
      `/projects/${project}/customers/${encodeURIComponent(customer)}/subscriptions?limit=100`,
    )
    const found = list.items.find((s) => String(s.store_subscription_identifier) === transaction)
    return found?.starts_at ? new Date(found.starts_at) : null
  } catch {
    return null
  }
}

export const revenuecat: MoneyGateway = {
  id: 'revenuecat',
  name: 'RevenueCat',
  keyPlaceholder: 'sk_...',
  keyHelp: {
    en: 'Octadash only reads: the project, its products and each customer’s subscriptions. Create a secret API key (v2) in RevenueCat › Project settings › API keys with Read only on Customer information and Project configuration, and No access on the rest. The key is stored encrypted and never comes back to the browser.',
    'pt-BR':
      'O Octadash só lê: o projeto, os produtos dele e as assinaturas de cada cliente. Crie uma chave secreta (v2) em RevenueCat › Project settings › API keys com Read only em Customer information e Project configuration, e No access no resto. A chave fica guardada criptografada e nunca volta para o navegador.',
  },
  keyGuide: {
    url: 'https://app.revenuecat.com/',
    steps: [
      {
        en: 'Open your project in RevenueCat › Project settings › API keys and click New secret API key.',
        'pt-BR':
          'Abra o seu projeto no RevenueCat › Project settings › API keys e clique em New secret API key.',
      },
      {
        en: 'Name it Octadash, pick API version V2 and give Read only on Customer information and Project configuration, No access on the rest.',
        'pt-BR':
          'Dê o nome Octadash, escolha a versão V2 da API e dê Read only em Customer information e Project configuration, No access no resto.',
      },
      {
        en: 'Generate it and paste the key (sk_...) below.',
        'pt-BR': 'Gere a chave e cole (sk_...) abaixo.',
      },
    ],
  },
  webhookGuide: {
    url: 'https://app.revenuecat.com/',
    steps: [
      {
        en: 'Open your project in RevenueCat › Integrations › Webhooks and click Add new configuration.',
        'pt-BR':
          'Abra o seu projeto no RevenueCat › Integrations › Webhooks e clique em Add new configuration.',
      },
      {
        en: 'Name it Octadash, paste the webhook URL below and the authorization header value below.',
        'pt-BR':
          'Dê o nome Octadash, cole a URL do webhook abaixo e o valor do cabeçalho de autorização abaixo.',
      },
      {
        en: 'Send events for production purchases, for all apps of the project (each product then picks its apps in Octadash), every event type, and save.',
        'pt-BR':
          'Envie os eventos de compras de produção, de todos os apps do projeto (cada produto escolhe os apps dele no Octadash), todos os tipos de evento, e salve.',
      },
    ],
  },
  hasProducts: true,
  webhookOnly: true,

  async check(config, ctx) {
    try {
      const project = await projectOf(config, ctx)
      await get(config, ctx, `/projects/${project}/products?limit=1`)
      return { ok: true }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  },

  async products(config, ctx) {
    const project = await projectOf(config, ctx)
    const out: { id: string; name: string }[] = []
    let path: string | null = `/projects/${project}/products?limit=100`
    for (let page = 0; path && page < 100; page++) {
      const list: V2List<{ store_identifier: string; display_name?: string | null }> = await get(
        config,
        ctx,
        path,
      )
      for (const p of list.items)
        if (!out.some((o) => o.id === p.store_identifier))
          out.push({ id: p.store_identifier, name: p.display_name || p.store_identifier })
      path = list.next_page ?? null
    }
    return out
  },

  async apps(config, ctx) {
    const project = await projectOf(config, ctx)
    const out: GatewayProduct[] = []
    let path: string | null = `/projects/${project}/apps?limit=100`
    for (let page = 0; path && page < 20; page++) {
      const list: V2List<V2App> = await get(config, ctx, path)
      for (const a of list.items) {
        const bundle = a.app_store?.bundle_id ?? a.mac_app_store?.bundle_id
        out.push({ id: a.id, name: appName(a), ...(bundle ? { appleBundleId: bundle } : {}) })
      }
      path = list.next_page ?? null
    }
    return out
  },

  // RevenueCat's API has no list of payments: they come from the webhook.
  async *payments() {},
  async *subscriptions() {},

  async webhook(input, config, ctx) {
    verifyRevenueCatAuthorization(input.headers.get('authorization'), config.webhookSecret)
    const e = (JSON.parse(input.body) as { event?: RevenueCatEvent }).event
    if (!e) return { payments: [], subscriptions: [] }
    const result: WebhookResult = { ...revenueCatEvent(e), eventId: e.id }
    if (
      result.subscriptions.length > 0 &&
      e.type !== 'INITIAL_PURCHASE' &&
      e.original_transaction_id
    ) {
      const started = await startOf(
        config,
        ctx,
        e.app_user_id ?? e.original_app_user_id ?? '',
        e.original_transaction_id,
      )
      if (started) {
        for (const s of result.subscriptions) s.startedAt = started
        result.facts = { startedAt: started.getTime() }
      }
    }
    return result
  },

  replay(body, facts) {
    const e = (JSON.parse(body) as { event?: RevenueCatEvent }).event
    if (!e) return { payments: [], subscriptions: [] }
    const result: WebhookResult = { ...revenueCatEvent(e), eventId: e.id }
    if (typeof facts.startedAt === 'number')
      for (const s of result.subscriptions) s.startedAt = new Date(facts.startedAt)
    return result
  },
}
