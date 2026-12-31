import { createHmac } from 'node:crypto'
import type { IntegrationContext } from '../types'
import { periodOf } from './revenuecat'
import { perMonth, requestJson, sameText } from './shared'
import {
  GatewayError,
  type MoneyConfig,
  type MoneyGateway,
  type MoneyPayment,
  type MoneySubscription,
  type PaymentDispute,
  type WebhookInput,
  WebhookSignatureError,
} from './types'

/**
 * AbacatePay (API v2). One sale can show in three places: the checkout
 * (bill_...), the charge behind it (char_..., card_...) and the account's
 * statement. Each payment here has one id wherever it was read, so nothing
 * counts twice:
 *
 * - a one-time checkout: the checkout's id;
 * - a charge made through the API (transparent checkout): the charge's id;
 * - a subscription or a payment link, which repeat their checkout at every
 *   payment: the id of the charge in the statement.
 */
const BASE = 'https://api.abacatepay.com/v2'
const PAGE = 100
const DAY = 86_400_000
/** How long after a checkout is made its payment is looked for (a boleto takes days). */
const PAID_WITHIN = 7 * DAY
/** How far back the charge of a refund seen now is looked for. */
const REFUND_BACK = 120 * DAY
/** More checkouts than this to look up: they are listed whole instead of one by one. */
const LIST_ALL_OVER = 50

interface Envelope<T> {
  data: T | null
  success?: boolean
  error?: string | null
  pagination?: { hasMore?: boolean; next?: string | null } | null
}

export interface AbacateCheckout {
  id: string
  externalId?: string | null
  amount: number
  paidAmount?: number | null
  platformFee?: number | null
  status: string
  frequency?: string | null
  items?: { id: string; quantity?: number }[] | null
  methods?: string[] | null
  customerId?: string | null
  isUpSell?: boolean | null
  metadata?: Record<string, unknown> | null
  createdAt: string
  updatedAt?: string | null
}

export interface AbacateSubscription {
  id: string
  checkoutId?: string | null
  customerId?: string | null
  amount: number
  status: string
  /** Only in webhooks: the billing cycle. */
  frequency?: string | null
  trialEndsAt?: string | null
  currentPeriodStart?: string | null
  currentPeriodEnd?: string | null
  canceledAt?: string | null
  cancelledDueTo?: string | null
  createdAt: string
  updatedAt?: string | null
}

export interface AbacateStatementItem {
  id: string
  movements: {
    amount: number
    kind: string
    method?: string | null
    category: string
    balanceEffect: string
  }[]
  createdAt: string
  checkoutId?: string | null
  paymentIntentId?: string | null
  customer?: { publicId?: string | null } | null
}

interface AbacateProduct {
  id: string
  name: string
  cycle?: string | null
}

interface AbacateEvent {
  id?: string
  event: string
  data?: {
    checkout?: AbacateCheckout
    transparent?: AbacateCheckout
    subscription?: AbacateSubscription
    payment?: { id: string; status?: string; amount?: number; createdAt?: string } | null
    customer?: { id?: string | null } | null
    payerInformation?: { method?: string | null } | null
  } | null
}

/** A charge as the statement shows it: what came in, the fee and what was given back. */
export interface AbacateCharge {
  id: string
  checkoutId: string
  amount: number
  fee: number | null
  refunded: number
  /** When it was paid; null when only its refund was read. */
  at: Date | null
  method: string
  customer: string
}

/** The events Money reads. */
export const ABACATE_EVENTS = [
  'checkout.completed',
  'checkout.refunded',
  'checkout.disputed',
  'checkout.lost',
  'transparent.completed',
  'transparent.refunded',
  'transparent.disputed',
  'transparent.lost',
  'subscription.completed',
  'subscription.trial_started',
  'subscription.renewed',
  'subscription.cancelled',
]
/** Events AbacatePay sends that its API did not always accept when a webhook is made. */
const NEWER_EVENTS = ['subscription.payment_failed', 'subscription.plan_changed']

/** The day in São Paulo of a moment, as the API's date filters read it. */
const brDay = (date: Date) => new Date(date.getTime() - 3 * 3_600_000).toISOString().slice(0, 10)

/** The same Pix charge is char_... in the statement and pix_char_... elsewhere: one id for both. */
export const abacateChargeId = (id: string) => id.replace(/^pix_/, '')

async function call<T>(
  config: MoneyConfig,
  ctx: IntegrationContext,
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<Envelope<T>> {
  const body = await requestJson<Envelope<T>>(
    ctx,
    `${BASE}${path}`,
    { authorization: `Bearer ${config.key}`, 'user-agent': 'Octadash' },
    init,
  )
  // An error can come with a 200.
  if (body.success === false || body.error) throw new GatewayError(body.error || 'refused', 400)
  return body
}

/** Every page of a list. */
async function* pages<T>(
  config: MoneyConfig,
  ctx: IntegrationContext,
  path: string,
  query: Record<string, string> = {},
): AsyncGenerator<T[], void, undefined> {
  let after = ''
  for (;;) {
    const search = new URLSearchParams({
      ...query,
      limit: String(PAGE),
      ...(after ? { after } : {}),
    })
    const body = await call<T[]>(config, ctx, `${path}?${search}`)
    if (Array.isArray(body.data) && body.data.length > 0) yield body.data
    const next = body.pagination?.next
    if (!body.pagination?.hasMore || !next || next === after) return
    after = next
  }
}

/** One item by id; null when the account has none with it. */
async function find<T>(
  config: MoneyConfig,
  ctx: IntegrationContext,
  path: string,
  id: string,
): Promise<T | null> {
  try {
    return (await call<T>(config, ctx, `${path}?id=${encodeURIComponent(id)}`)).data ?? null
  } catch (err) {
    if (err instanceof GatewayError && [400, 404, 422].includes(err.status)) return null
    throw err
  }
}

const methodOf = (value: string | null | undefined): string => {
  if (!value) return ''
  if (value.startsWith('PIX')) return 'pix'
  return value.toLowerCase()
}

/** The method a charge's id says: char_ and pix_char_ are Pix, card_ is card, bole_ is boleto. */
const methodOfId = (id: string): string => {
  if (/^(pix_)?char_/.test(id)) return 'pix'
  if (id.startsWith('card_')) return 'card'
  return id.startsWith('bole_') ? 'boleto' : ''
}

/** The `product` metadata, or the external id the app gave. */
function tagOf(c: AbacateCheckout | null): string {
  const product = c?.metadata?.product
  return typeof product === 'string' && product ? product : (c?.externalId ?? '')
}

const productsOf = (c: AbacateCheckout | null): string[] => (c?.items ?? []).map((i) => i.id)

/** The statement's lines as charges, one per charge. Lines that are not a charge are left out. */
export function abacateCharges(
  items: AbacateStatementItem[],
  into = new Map<string, AbacateCharge>(),
): Map<string, AbacateCharge> {
  for (const item of items) {
    if (!item.paymentIntentId && !item.checkoutId) continue
    const paid = item.movements.filter(
      (m) => m.category === 'transaction' && (m.kind === 'DEPOSIT' || m.kind === 'CARD_APPROVED'),
    )
    const back = item.movements.filter((m) => m.category === 'refund' || m.category === 'reversal')
    // A line that does not touch the balance is not a fee charged, except on a
    // card sale, whose money has not reached the balance yet either.
    const credited = paid.some((m) => m.balanceEffect === 'credit')
    const fees = item.movements.filter(
      (m) => m.category === 'fee' && (m.balanceEffect !== 'none' || !credited),
    )
    if (paid.length === 0 && back.length === 0) continue
    const id = abacateChargeId(item.paymentIntentId || item.id)
    const charge = into.get(id) ?? {
      id,
      checkoutId: item.checkoutId ?? '',
      amount: 0,
      fee: null,
      refunded: 0,
      at: null,
      method: '',
      customer: '',
    }
    if (paid.length > 0) {
      const at = new Date(item.createdAt)
      charge.amount += paid.reduce((s, m) => s + m.amount, 0)
      if (!charge.at || at < charge.at) charge.at = at
      if (fees.length > 0)
        charge.fee =
          (charge.fee ?? 0) +
          fees.reduce((s, m) => s + (m.balanceEffect === 'credit' ? -m.amount : m.amount), 0)
      charge.method ||= paid.some((m) => m.kind === 'CARD_APPROVED')
        ? 'card'
        : methodOf(paid[0]?.method)
    }
    // A refund that was undone comes back as a credit.
    charge.refunded += back.reduce(
      (s, m) => s + (m.balanceEffect === 'credit' ? -m.amount : m.amount),
      0,
    )
    charge.customer ||= item.customer?.publicId ?? ''
    into.set(id, charge)
  }
  return into
}

/** The statement from `since`: money that came in, cards approved and refunds. */
async function readStatement(
  config: MoneyConfig,
  ctx: IntegrationContext,
  since: Date,
  until?: Date,
): Promise<Map<string, AbacateCharge>> {
  const seen = new Set<string>()
  const charges = new Map<string, AbacateCharge>()
  for (const kind of ['DEPOSIT', 'CARD_APPROVED', 'REFUND']) {
    const query = {
      kind,
      startDate: brDay(since),
      ...(until ? { endDate: brDay(until) } : {}),
    }
    for await (const page of pages<AbacateStatementItem>(
      config,
      ctx,
      '/bank-statement/list',
      query,
    )) {
      // A line that shows under two kinds counts once.
      const fresh = page.filter((i) => !seen.has(i.id))
      for (const i of fresh) seen.add(i.id)
      abacateCharges(fresh, charges)
    }
  }
  return charges
}

const givenBack = (charges: AbacateCharge[]) =>
  Math.max(
    0,
    charges.reduce((s, c) => s + c.refunded, 0),
  )

/** The earliest payment of these charges. */
const paidAt = (charges: AbacateCharge[]): Date | undefined =>
  charges.flatMap((c) => (c.at ? [c.at] : [])).sort((a, b) => a.getTime() - b.getTime())[0]

/**
 * A one-time checkout, or a charge made through the API, with what the
 * statement says of it. Null when nobody paid: a checkout left open, expired
 * or canceled is not a payment, nor is one closed by a 100% coupon.
 */
export function abacateSale(
  c: AbacateCheckout,
  charges: AbacateCharge[] = [],
  seen: { at?: Date; method?: string | null; customer?: string | null; dispute?: 'lost' } = {},
): MoneyPayment | null {
  const failed = c.status === 'FAILED'
  if (!failed && !['PAID', 'APPROVED', 'REFUNDED', 'UNDER_DISPUTE'].includes(c.status)) return null
  const amount = c.paidAmount || c.amount
  if (!amount) return null
  const back = Math.min(amount, givenBack(charges))
  const disputed = c.status === 'UNDER_DISPUTE'
  // A disputed payment counts as given back until it is won, as with the other gateways.
  const refunded = disputed ? amount : c.status === 'REFUNDED' ? back || amount : back
  const dispute: PaymentDispute | undefined = disputed ? 'open' : seen.dispute
  const methods = c.methods ?? []
  // What left the balance, by the statement. The checkout's own `platformFee`
  // can say another number, so it counts only until the statement has the line.
  // The fee of an upsell's event is the upsell's alone, and the amount is both.
  const fees = charges.filter((x) => x.fee !== null)
  const fee = fees.length
    ? fees.reduce((s, x) => s + (x.fee ?? 0), 0)
    : c.isUpSell
      ? null
      : (c.platformFee ?? null)
  return {
    id: abacateChargeId(c.id),
    status: failed ? 'failed' : refunded >= amount ? 'refunded' : 'paid',
    amount,
    refunded: failed ? 0 : refunded,
    fee: failed ? null : fee,
    currency: 'BRL',
    method:
      methodOf(seen.method) ||
      methodOfId(c.id) ||
      charges.find((x) => x.method)?.method ||
      (methods.length === 1 ? methodOf(methods[0]) : ''),
    customer: seen.customer || c.customerId || charges.find((x) => x.customer)?.customer || '',
    subscriptionId: '',
    at: paidAt(charges) ?? seen.at ?? new Date(c.createdAt),
    failure: failed ? 'refused' : '',
    products: productsOf(c),
    tag: tagOf(c),
    ...(dispute ? { dispute } : {}),
    // AbacatePay charges in reais, in Brazil.
    country: 'BR',
  }
}

/** A payment of a subscription or of a payment link, from the statement. */
function repeatedPayment(
  charge: AbacateCharge,
  checkout: AbacateCheckout,
  subscription: AbacateSubscription | undefined,
): MoneyPayment | null {
  if (!charge.at || charge.amount <= 0) return null
  const refunded = Math.min(charge.amount, Math.max(0, charge.refunded))
  return {
    id: charge.id,
    status: refunded >= charge.amount ? 'refunded' : 'paid',
    amount: charge.amount,
    refunded,
    fee: charge.fee,
    currency: 'BRL',
    method: charge.method || methodOfId(charge.id),
    customer: charge.customer || subscription?.customerId || '',
    subscriptionId: subscription?.id ?? '',
    at: charge.at,
    failure: '',
    products: productsOf(checkout),
    tag: tagOf(checkout),
    country: 'BR',
  }
}

/** Looks up the checkout behind a charge, each one once. */
function createLookup(config: MoneyConfig, ctx: IntegrationContext) {
  const checkouts = new Map<string, { once: boolean; checkout: AbacateCheckout } | null>()
  const subscriptions = new Map<string, AbacateSubscription[]>()
  let listed = false
  return {
    /** Subscriptions and links listed whole: fewer calls than one by one when there are many. */
    async all() {
      listed = true
      for (const path of ['/subscriptions/checkouts/list', '/payment-links/list'])
        for await (const page of pages<AbacateCheckout>(config, ctx, path))
          for (const checkout of page) checkouts.set(checkout.id, { once: false, checkout })
      for await (const page of pages<AbacateSubscription>(config, ctx, '/subscriptions/list'))
        for (const s of page) {
          const id = s.checkoutId ?? ''
          subscriptions.set(id, [...(subscriptions.get(id) ?? []), s])
        }
    },
    async checkout(id: string) {
      const known = checkouts.get(id)
      if (known !== undefined) return known
      let found: { once: boolean; checkout: AbacateCheckout } | null = null
      for (const path of ['/subscriptions/checkouts/get', '/payment-links/get', '/checkouts/get']) {
        const once = path === '/checkouts/get'
        if (listed && !once) continue
        const checkout = await find<AbacateCheckout>(config, ctx, path, id)
        if (!checkout) continue
        found = { once, checkout }
        break
      }
      checkouts.set(id, found)
      return found
    },
    /** The customer's subscription from a checkout: one checkout can start several. */
    async subscription(checkoutId: string, customer: string) {
      let list = subscriptions.get(checkoutId)
      if (!list) {
        list = []
        if (!listed)
          for await (const page of pages<AbacateSubscription>(config, ctx, '/subscriptions/list', {
            checkoutId,
          }))
            list.push(...page)
        subscriptions.set(checkoutId, list)
      }
      return (
        list.find((s) => customer && s.customerId === customer) ??
        (list.length === 1 ? list[0] : undefined)
      )
    },
  }
}

const CYCLES: Record<string, [string, number]> = {
  WEEKLY: ['week', 1],
  MONTHLY: ['month', 1],
  QUARTERLY: ['month', 3],
  SEMIANNUALLY: ['month', 6],
  ANNUALLY: ['year', 1],
}

/** Ends that a failed payment or a dispute caused, not the customer. */
const INVOLUNTARY: Record<string, string> = {
  max_payment_retries_exceeded: 'payment_failed',
  dispute_opened: 'payment_disputed',
}

export function abacateSubscription(
  s: AbacateSubscription,
  from: { checkout: AbacateCheckout | null; cycle?: string | null; customer?: string | null },
  now: Date,
  event = '',
): MoneySubscription {
  const canceled = s.status === 'CANCELLED'
  const trialEnd = s.trialEndsAt ? new Date(s.trialEndsAt) : null
  const trialing = event === 'subscription.trial_started' || (trialEnd !== null && trialEnd > now)
  const ends = s.currentPeriodEnd ? new Date(s.currentPeriodEnd) : null
  // A day of grace: a renewal takes hours to be charged.
  const late =
    event === 'subscription.payment_failed' ||
    (!event && ends !== null && now.getTime() - ends.getTime() > DAY)
  let cycle = CYCLES[s.frequency ?? ''] ?? CYCLES[from.cycle ?? '']
  if (!cycle && !trialing && s.currentPeriodStart && ends) {
    const period = periodOf(Date.parse(s.currentPeriodStart), ends.getTime())
    if (period) cycle = [period.interval, period.count]
  }
  const due = s.cancelledDueTo ?? ''
  const reason = INVOLUNTARY[due]
  return {
    id: s.id,
    status: canceled ? 'canceled' : trialing ? 'trialing' : late ? 'past_due' : 'active',
    mrr: cycle ? perMonth(s.amount, cycle[0], cycle[1]) : null,
    currency: 'BRL',
    customer: from.customer || s.customerId || '',
    startedAt: new Date(s.createdAt),
    canceledAt: canceled ? new Date(s.canceledAt ?? s.updatedAt ?? now) : null,
    // A webhook does not say the trial: the one the list gave stays.
    ...(s.trialEndsAt === undefined ? {} : { trialEnd }),
    ...(canceled && due ? { endReason: reason ? 'involuntary' : 'voluntary' } : {}),
    ...(canceled && reason ? { cancelReason: reason } : {}),
    products: productsOf(from.checkout),
    tag: tagOf(from.checkout),
  }
}

/** Standard Webhooks' secret: base64 after `whsec_`, else the text itself. */
const standardKey = (secret: string) =>
  secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret)

/**
 * Checks a webhook came from the account. AbacatePay sends the webhook's
 * secret in a header; its own signature uses a key it publishes, the same for
 * everyone, so it proves nothing more. When it sends Standard Webhooks
 * headers (standardwebhooks.com), that signature, made with the secret, is
 * the one checked.
 */
function checkWebhook(input: WebhookInput, secret: string | undefined) {
  if (!secret) throw new WebhookSignatureError()
  const id = input.headers.get('webhook-id')
  const timestamp = input.headers.get('webhook-timestamp')
  const signature = input.headers.get('webhook-signature')
  if (id && timestamp && signature) {
    const age = Math.abs(input.received.getTime() / 1000 - Number(timestamp))
    if (!(age <= 300)) throw new WebhookSignatureError('webhook too old')
    const expected = createHmac('sha256', standardKey(secret))
      .update(`${id}.${timestamp}.${input.body}`, 'utf8')
      .digest('base64')
    if (signature.split(' ').some((s) => s.startsWith('v1,') && sameText(s.slice(3), expected)))
      return
    throw new WebhookSignatureError()
  }
  if (!sameText(input.headers.get('x-webhook-secret') ?? '', secret))
    throw new WebhookSignatureError()
}

/** What the statement says of one sale: around the day it was made, and now (a refund). */
async function saleCharges(
  config: MoneyConfig,
  ctx: IntegrationContext,
  c: AbacateCheckout,
  now: Date,
): Promise<AbacateCharge[]> {
  const made = new Date(c.createdAt)
  const until = new Date(made.getTime() + PAID_WITHIN)
  const recent = new Date(now.getTime() - DAY)
  const id = abacateChargeId(c.id)
  const windows =
    until >= recent
      ? [[made, now]]
      : [
          [made, until],
          [recent, now],
        ]
  const charges: AbacateCharge[] = []
  for (const [from, to] of windows as [Date, Date][])
    for (const charge of (await readStatement(config, ctx, from, to)).values())
      if (charge.checkoutId === c.id || charge.id === id) charges.push(charge)
  return charges
}

export const abacatepay: MoneyGateway = {
  id: 'abacatepay',
  name: 'AbacatePay',
  keyPlaceholder: 'abc_prod_...',
  keyHelp: {
    en: 'Tick only: CHECKOUT:READ, TRANSPARENT:READ, SUBSCRIPTION:READ, PRODUCT:READ, BANK_STATEMENT:READ and STORE:READ (the balance). Add WEBHOOK:CREATE, WEBHOOK:READ and WEBHOOK:DELETE and Octadash adds its own webhook, so payments show in seconds. None of them can charge, refund or withdraw.',
    'pt-BR':
      'Marque só CHECKOUT:READ, TRANSPARENT:READ, SUBSCRIPTION:READ, PRODUCT:READ, BANK_STATEMENT:READ e STORE:READ (o saldo). Com WEBHOOK:CREATE, WEBHOOK:READ e WEBHOOK:DELETE, o Octadash cria o próprio webhook e os pagamentos aparecem em segundos. Nenhuma delas cobra, estorna ou saca.',
  },
  keyGuide: {
    url: 'https://app.abacatepay.com',
    steps: [
      {
        en: 'In AbacatePay, with Test mode off, open Integração › Chaves de API and click Nova chave. It asks for two-step verification to be on.',
        'pt-BR':
          'Na AbacatePay, com o Modo Teste desligado, abra Integração › Chaves de API e clique em Nova chave. Ela pede a verificação em duas etapas ligada.',
      },
      {
        en: 'Name it Octadash, choose API v2 and tick CHECKOUT:READ, TRANSPARENT:READ, SUBSCRIPTION:READ, PRODUCT:READ, BANK_STATEMENT:READ, STORE:READ, WEBHOOK:CREATE, WEBHOOK:READ and WEBHOOK:DELETE. They cannot be changed later.',
        'pt-BR':
          'Dê o nome Octadash, escolha a API v2 e marque CHECKOUT:READ, TRANSPARENT:READ, SUBSCRIPTION:READ, PRODUCT:READ, BANK_STATEMENT:READ, STORE:READ, WEBHOOK:CREATE, WEBHOOK:READ e WEBHOOK:DELETE. Não dá para mudar depois.',
      },
      {
        en: 'Copy it right away: AbacatePay shows it only once. It starts with abc_prod_.',
        'pt-BR': 'Copie na hora: a AbacatePay mostra a chave uma vez só. Ela começa com abc_prod_.',
      },
    ],
  },
  webhookGuide: {
    url: 'https://app.abacatepay.com/webhooks',
    steps: [
      {
        en: 'In AbacatePay, open Integração › Webhooks, click Criar webhook and choose Webhook v2.',
        'pt-BR':
          'Na AbacatePay, abra Integração › Webhooks, clique em Criar webhook e escolha Webhook v2.',
      },
      {
        en: 'Paste the webhook URL and, as its secret, the token below.',
        'pt-BR': 'Cole a URL do webhook e, como secret, o token abaixo.',
      },
      {
        en: 'Tick every checkout.*, transparent.* and subscription.* event, and save.',
        'pt-BR': 'Marque todos os eventos checkout.*, transparent.* e subscription.*, e salve.',
      },
    ],
  },

  async createWebhook(config, input, ctx) {
    const old: string[] = []
    for await (const page of pages<{ id: string; endpoint: string }>(config, ctx, '/webhooks/list'))
      for (const w of page) if (w.endpoint === input.url) old.push(w.id)
    const create = (events: string[]) =>
      call<{ id: string }>(config, ctx, '/webhooks/create', {
        method: 'POST',
        body: { name: input.name, endpoint: input.url, secret: input.token, events },
      })
    let made: Envelope<{ id: string }>
    try {
      made = await create([...ABACATE_EVENTS, ...NEWER_EVENTS])
    } catch (err) {
      if (!(err instanceof GatewayError) || ![400, 422].includes(err.status)) throw err
      made = await create(ABACATE_EVENTS)
    }
    // A webhook cannot be edited: the new one takes the place of the old. One
    // that stays is harmless, its deliveries are refused with the old secret.
    for (const id of old)
      await call(config, ctx, `/webhooks/delete?id=${encodeURIComponent(id)}`, {
        method: 'POST',
      }).catch(() => {})
    return { id: made.data?.id ?? '' }
  },

  hasProducts: true,

  async check(config, ctx) {
    const missing: string[] = []
    for (const [path, permission] of [
      ['/checkouts/list', 'CHECKOUT:READ'],
      ['/transparents/list', 'TRANSPARENT:READ'],
      ['/subscriptions/list', 'SUBSCRIPTION:READ'],
      ['/products/list', 'PRODUCT:READ'],
      ['/bank-statement/list', 'BANK_STATEMENT:READ'],
    ] as const) {
      try {
        await call(config, ctx, `${path}?limit=1`)
      } catch (err) {
        const message = (err as Error).message
        if (!/insufficient permission/i.test(message)) return { ok: false, message }
        missing.push(permission)
      }
    }
    if (missing.length === 0) return { ok: true }
    return { ok: false, message: `missing permission: ${missing.join(', ')}` }
  },

  async products(config, ctx) {
    const out: { id: string; name: string }[] = []
    for await (const page of pages<AbacateProduct>(config, ctx, '/products/list'))
      out.push(...page.map((p) => ({ id: p.id, name: p.name })))
    return out
  },

  async balance(config, ctx) {
    const { data } = await call<{ balance?: { available?: number; pending?: number } }>(
      config,
      ctx,
      '/stores/get',
    )
    return {
      available: [{ currency: 'BRL', amount: data?.balance?.available ?? 0 }],
      // Card sales waiting to be credited, already without the fee.
      incoming: [{ currency: 'BRL', amount: data?.balance?.pending ?? 0 }],
    }
  },

  async *payments(config, ctx, since) {
    const statement = await readStatement(config, ctx, since)
    const byCheckout = new Map<string, AbacateCharge[]>()
    for (const charge of statement.values())
      if (charge.checkoutId)
        byCheckout.set(charge.checkoutId, [...(byCheckout.get(charge.checkoutId) ?? []), charge])
    const query = { startDate: brDay(since) }
    const seen = new Set<string>()

    for await (const page of pages<AbacateCheckout>(config, ctx, '/checkouts/list', query)) {
      const out: MoneyPayment[] = []
      for (const c of page) {
        if (c.frequency && c.frequency !== 'ONE_TIME') continue
        seen.add(c.id)
        const payment = abacateSale(c, byCheckout.get(c.id))
        if (payment) out.push(payment)
      }
      if (out.length > 0) yield out
    }
    for await (const page of pages<AbacateCheckout>(config, ctx, '/transparents/list', query)) {
      const out: MoneyPayment[] = []
      for (const c of page) {
        const id = abacateChargeId(c.id)
        const charge = statement.get(id)
        // The charge behind a checkout already read is the same money.
        if (charge?.checkoutId && seen.has(charge.checkoutId)) continue
        seen.add(id)
        const payment = abacateSale(c, charge ? [charge] : [])
        if (payment) out.push(payment)
      }
      if (out.length > 0) yield out
    }

    // What is left in the statement: subscriptions, payment links, and sales
    // made before `since` that were paid or refunded after it.
    const rest = [...statement.values()].filter(
      (c) => !seen.has(c.id) && !(c.checkoutId && seen.has(c.checkoutId)),
    )
    if (rest.length === 0) return
    const earlier = rest.some((c) => !c.at)
      ? await readStatement(config, ctx, new Date(since.getTime() - REFUND_BACK))
      : statement
    const lookup = createLookup(config, ctx)
    if (new Set(rest.map((c) => c.checkoutId)).size > LIST_ALL_OVER) await lookup.all()
    let out: MoneyPayment[] = []
    for (const { id, checkoutId } of rest) {
      const charge = earlier.get(id)
      if (!charge || (checkoutId && seen.has(checkoutId))) continue
      const found = checkoutId ? await lookup.checkout(checkoutId) : null
      let payment: MoneyPayment | null = null
      if (found?.once) {
        seen.add(checkoutId)
        payment = abacateSale(
          found.checkout,
          [...earlier.values()].filter((c) => c.checkoutId === checkoutId),
        )
      } else if (found) {
        const subscription = await lookup.subscription(checkoutId, charge.customer)
        payment = repeatedPayment(charge, found.checkout, subscription)
      } else {
        // Money with no charge behind it (a Pix to the account's key) is not a sale.
        const made =
          (id.startsWith('char_')
            ? await find<AbacateCheckout>(config, ctx, '/transparents/get', `pix_${id}`)
            : null) ?? (await find<AbacateCheckout>(config, ctx, '/transparents/get', id))
        payment = made ? abacateSale(made, [charge]) : null
      }
      if (payment) out.push(payment)
      if (out.length >= PAGE) {
        yield out
        out = []
      }
    }
    if (out.length > 0) yield out
  },

  async *subscriptions(config, ctx) {
    const now = new Date()
    const cycles = new Map<string, string>()
    for await (const page of pages<AbacateProduct>(config, ctx, '/products/list'))
      for (const p of page) if (p.cycle) cycles.set(p.id, p.cycle)
    const checkouts = new Map<string, AbacateCheckout>()
    for await (const page of pages<AbacateCheckout>(config, ctx, '/subscriptions/checkouts/list'))
      for (const c of page) checkouts.set(c.id, c)
    for await (const page of pages<AbacateSubscription>(config, ctx, '/subscriptions/list')) {
      const out = page
        .filter((s) => s.status !== 'PENDING')
        .map((s) => {
          const checkout = checkouts.get(s.checkoutId ?? '') ?? null
          const cycle = productsOf(checkout)
            .map((id) => cycles.get(id))
            .find(Boolean)
          return abacateSubscription(s, { checkout, cycle }, now)
        })
      if (out.length > 0) yield out
    }
  },

  async webhook(input, config, ctx) {
    checkWebhook(input, config.webhookSecret)
    const event = JSON.parse(input.body) as AbacateEvent
    const { data } = event
    const now = input.received
    const payments: MoneyPayment[] = []
    const subscriptions: MoneySubscription[] = []
    const result = { payments, subscriptions, ...(event.id ? { eventId: event.id } : {}) }
    // The statement is a help here: without it, the 5-minute read completes the payment.
    const reading = { fetch: ctx.fetch, signal: ctx.signal ?? AbortSignal.timeout(8_000) }
    const customer = data?.customer?.id

    if (data?.subscription && event.event.startsWith('subscription.')) {
      const s = data.subscription
      const checkout = data.checkout ?? null
      subscriptions.push(abacateSubscription(s, { checkout, customer }, now, event.event))
      // A paid cycle also comes as checkout.completed, read below; a refused one only here.
      if (event.event === 'subscription.payment_failed') {
        const { payment } = data
        const refused = payment?.status === 'FAILED' ? payment : null
        payments.push({
          id: refused ? abacateChargeId(refused.id) : (event.id ?? `${s.id}-${now.getTime()}`),
          status: 'failed',
          amount: refused?.amount || s.amount,
          refunded: 0,
          fee: null,
          currency: 'BRL',
          method: methodOf(data.payerInformation?.method) || methodOfId(refused?.id ?? ''),
          customer: customer || s.customerId || '',
          subscriptionId: s.id,
          at: refused?.createdAt ? new Date(refused.createdAt) : now,
          failure: 'refused',
          products: productsOf(checkout),
          tag: tagOf(checkout),
          country: 'BR',
        })
      }
      return result
    }

    const sale = event.event.startsWith('checkout.')
      ? data?.checkout
      : event.event.startsWith('transparent.')
        ? data?.transparent
        : undefined
    if (!sale) return result
    const completed = event.event.endsWith('.completed')
    const repeats = Boolean(data?.checkout && sale.frequency && sale.frequency !== 'ONE_TIME')
    if (repeats) {
      // The checkout is the same at every payment: the statement says which charge this is.
      const back = completed ? DAY : REFUND_BACK
      try {
        const lookup = createLookup(config, reading)
        for (const charge of (
          await readStatement(config, reading, new Date(now.getTime() - back))
        ).values()) {
          if (charge.checkoutId !== sale.id || (!completed && charge.refunded <= 0)) continue
          const subscription =
            sale.frequency === 'SUBSCRIPTION'
              ? await lookup.subscription(sale.id, charge.customer)
              : undefined
          const payment = repeatedPayment(charge, sale, subscription)
          if (payment) payments.push(payment)
        }
      } catch {
        // Left to the 5-minute read.
      }
      return result
    }
    const charges = completed ? [] : await saleCharges(config, reading, sale, now).catch(() => [])
    const payment = abacateSale(sale, charges, {
      at: completed ? new Date(sale.updatedAt ?? now) : undefined,
      method: data?.payerInformation?.method,
      customer,
      ...(event.event.endsWith('.lost') ? { dispute: 'lost' } : {}),
    })
    if (payment) {
      if (event.event.endsWith('.disputed') && !payment.dispute)
        payment.dispute = sale.status === 'REFUNDED' ? 'lost' : 'won'
      payments.push(payment)
    }
    return result
  },
}
