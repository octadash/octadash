import type { IntegrationContext } from '../types'
import { getJson, hmacHex, perMonth, sameText } from './shared'
import {
  type MoneyConfig,
  type MoneyGateway,
  type MoneyPayment,
  type MoneySubscription,
  type PaymentDispute,
  type PaymentStatus,
  type SubscriptionStatus,
  WebhookSignatureError,
} from './types'

const API = 'https://api.stripe.com/v1'
/** Pinned so the shapes below do not move under us. */
const VERSION = '2024-06-20'
/** Seconds a signed webhook stays valid, as Stripe's own libraries do. */
const TOLERANCE = 300

interface StripeList<T> {
  data: T[]
  has_more: boolean
}

interface StripeInvoice {
  id: string
  subscription?: string | null
  /** Tax on the invoice, in minor units (API versions before 2025-03-31). */
  tax?: number | null
  /** Taxes on the invoice (API version 2025-03-31 and later). */
  total_taxes?: { amount: number }[] | null
  lines?: { data: { price?: { product?: string } | null }[] }
}

export interface StripeCharge {
  id: string
  amount: number
  amount_refunded: number
  currency: string
  status: 'succeeded' | 'pending' | 'failed'
  refunded: boolean
  /** A chargeback was opened on it (won or not). */
  disputed?: boolean
  created: number
  customer: string | null
  failure_code?: string | null
  failure_message?: string | null
  payment_method_details?: { type?: string; card?: { country?: string | null } | null } | null
  billing_details?: { address?: { country?: string | null } | null } | null
  balance_transaction?: string | { fee: number } | null
  invoice?: string | StripeInvoice | null
  metadata?: Record<string, string>
}

export interface StripeSubscription {
  id: string
  status: string
  customer: string
  start_date: number
  canceled_at: number | null
  trial_end?: number | null
  ended_at?: number | null
  /**
   * reason: cancellation_requested, payment_failed or payment_disputed.
   * feedback: what the customer picked when canceling (too_expensive, unused...).
   */
  cancellation_details?: { reason?: string | null; feedback?: string | null } | null
  metadata?: Record<string, string>
  items: {
    data: {
      quantity?: number
      price: {
        unit_amount: number | null
        currency: string
        product: string
        recurring?: { interval: string; interval_count: number } | null
      }
    }[]
  }
}

const headers = (config: MoneyConfig) => ({
  authorization: `Bearer ${config.key}`,
  'stripe-version': VERSION,
})

const get = <T>(config: MoneyConfig, ctx: IntegrationContext, path: string) =>
  getJson<T>(ctx, `${API}${path}`, headers(config))

/** A chargeback as Stripe gives it (`charge.dispute.*` events, `/disputes`). */
export interface StripeDispute {
  charge: string
  amount: number
  status: string
}

/**
 * Won when the money came back (or an inquiry closed without a chargeback),
 * lost when it did not, open otherwise.
 */
export function disputeState(status: string): PaymentDispute {
  if (status === 'won' || status === 'warning_closed' || status === 'prevented') return 'won'
  if (status === 'lost') return 'lost'
  return 'open'
}

/**
 * A charge in Money's shape. A chargeback open or lost counts as money given
 * back, as Stripe takes it from the balance when the dispute opens: the
 * disputed amount (or the whole charge, when the dispute is not known) is
 * refunded, so revenue never counts money the bank took back. A dispute won
 * gives it back.
 */
export function stripePayment(c: StripeCharge, dispute?: StripeDispute | null): MoneyPayment {
  const invoice = typeof c.invoice === 'object' && c.invoice ? c.invoice : null
  const balance = typeof c.balance_transaction === 'object' ? c.balance_transaction : null
  const state = dispute ? disputeState(dispute.status) : c.disputed ? 'open' : undefined
  const takenBack =
    state === 'open' || state === 'lost' ? Math.min(c.amount, dispute?.amount ?? c.amount) : 0
  const refunded = Math.min(c.amount, (c.amount_refunded ?? 0) + takenBack)
  const status: PaymentStatus =
    c.status === 'failed'
      ? 'failed'
      : c.status === 'pending'
        ? 'pending'
        : c.refunded || refunded >= c.amount
          ? 'refunded'
          : 'paid'
  return {
    id: c.id,
    status,
    amount: c.amount,
    refunded,
    fee: balance ? balance.fee : null,
    tax: invoiceTax(invoice, c.amount),
    currency: c.currency.toUpperCase(),
    method: c.payment_method_details?.type ?? '',
    customer: c.customer ?? '',
    subscriptionId: invoice?.subscription ?? '',
    at: new Date(c.created * 1000),
    failure: c.failure_code ?? c.failure_message ?? '',
    products: [
      ...new Set(
        (invoice?.lines?.data ?? []).flatMap((l) => (l.price?.product ? [l.price.product] : [])),
      ),
    ],
    tag: c.metadata?.product ?? '',
    ...(state ? { dispute: state } : {}),
    ...countryOf(c),
  }
}

/** The billing address's country, else the card's. */
function countryOf(c: StripeCharge): Pick<MoneyPayment, 'country'> {
  const country =
    c.billing_details?.address?.country || c.payment_method_details?.card?.country || ''
  return country ? { country: country.toUpperCase() } : {}
}

const SUBSCRIPTION_STATUS: Record<string, SubscriptionStatus> = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  unpaid: 'past_due',
  paused: 'paused',
  canceled: 'canceled',
  incomplete_expired: 'canceled',
}

/**
 * The tax a charge paid: its invoice's taxes (Stripe Tax or tax rates), never
 * more than the charge. Null without an invoice, or when the invoice does not
 * say: a Checkout payment with no invoice counts whole.
 */
function invoiceTax(invoice: StripeInvoice | null, amount: number): number | null {
  if (!invoice) return null
  const tax = invoice.total_taxes
    ? invoice.total_taxes.reduce((sum, t) => sum + (t.amount ?? 0), 0)
    : invoice.tax
  return tax == null ? null : Math.min(Math.max(tax, 0), amount)
}

/**
 * Why a Stripe subscription ended, from `cancellation_details`: who ended it
 * (`reason`) and, when the customer said, why (`feedback`).
 */
function stripeEndReason(
  s: StripeSubscription,
): Pick<MoneySubscription, 'endReason' | 'cancelReason'> {
  const reason = s.cancellation_details?.reason
  const feedback = s.cancellation_details?.feedback
  const said = feedback ? { cancelReason: feedback.toLowerCase() } : {}
  if (reason === 'cancellation_requested') return { endReason: 'voluntary', ...said }
  if (reason === 'payment_failed' || reason === 'payment_disputed')
    return { endReason: 'involuntary', cancelReason: reason }
  return said
}

export function stripeSubscription(s: StripeSubscription): MoneySubscription | null {
  const status = SUBSCRIPTION_STATUS[s.status]
  // "incomplete": the first payment never went through; not a subscription yet.
  if (!status) return null
  const items = s.items.data
  return {
    id: s.id,
    status,
    mrr: items.reduce(
      (sum, item) =>
        sum +
        perMonth(
          (item.price.unit_amount ?? 0) * (item.quantity ?? 1),
          item.price.recurring?.interval ?? 'month',
          item.price.recurring?.interval_count ?? 1,
        ),
      0,
    ),
    currency: (items[0]?.price.currency ?? 'usd').toUpperCase(),
    customer: s.customer,
    startedAt: new Date(s.start_date * 1000),
    canceledAt:
      status === 'canceled' ? new Date((s.ended_at ?? s.canceled_at ?? s.start_date) * 1000) : null,
    ...stripeEndReason(s),
    trialEnd: s.trial_end ? new Date(s.trial_end * 1000) : null,
    products: [...new Set(items.map((i) => i.price.product))],
    tag: s.metadata?.product ?? '',
  }
}

/**
 * The chargeback on a disputed charge, or null when the key cannot read
 * disputes (keys made before Octadash asked for it): the charge then counts as
 * an open dispute, the safe side for revenue.
 */
async function disputeOf(
  config: MoneyConfig,
  ctx: IntegrationContext,
  charge: StripeCharge,
): Promise<StripeDispute | null> {
  if (!charge.disputed) return null
  try {
    const list = await get<StripeList<StripeDispute>>(
      config,
      ctx,
      `/disputes?charge=${encodeURIComponent(charge.id)}&limit=1`,
    )
    return list.data[0] ?? null
  } catch {
    return null
  }
}

const withDispute = async (config: MoneyConfig, ctx: IntegrationContext, c: StripeCharge) =>
  stripePayment(c, await disputeOf(config, ctx, c))

const CHARGE_EXPAND = 'expand[]=data.invoice&expand[]=data.balance_transaction'

/** Checks a `Stripe-Signature` header: `t=<unix>,v1=<hex>[,v1=...]`. */
export function verifyStripeSignature(
  body: string,
  header: string | null,
  secret: string,
  now: Date,
): void {
  if (!header) throw new WebhookSignatureError('missing Stripe-Signature')
  const parts = header.split(',').map((p) => p.split('=') as [string, string])
  const t = parts.find(([k]) => k === 't')?.[1]
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v)
  if (!t || signatures.length === 0) throw new WebhookSignatureError()
  if (Math.abs(now.getTime() / 1000 - Number(t)) > TOLERANCE)
    throw new WebhookSignatureError('webhook too old')
  const expected = hmacHex(secret, `${t}.${body}`)
  if (!signatures.some((s) => sameText(s, expected))) throw new WebhookSignatureError()
}

export const stripe: MoneyGateway = {
  id: 'stripe',
  name: 'Stripe',
  keyPlaceholder: 'rk_live_...',
  keyHelp: {
    en: 'Octadash only reads: charges, disputes (chargebacks), invoices, subscriptions, products and balance (for fees and what the account holds). It can’t charge, refund or change anything. Create it in Stripe › Developers › API keys › Create restricted key, with Read on those six, and nothing else. The key is stored encrypted and never comes back to the browser.',
    'pt-BR':
      'O Octadash só lê: cobranças (charges), contestações (disputes), faturas (invoices), assinaturas, produtos e saldo (para as taxas e o que a conta tem). Ele não cobra, não estorna e não muda nada. Crie em Stripe › Desenvolvedores › Chaves de API › Criar chave restrita, com Leitura nesses seis e mais nada. A chave fica guardada criptografada e nunca volta para o navegador.',
  },
  keyGuide: {
    url: 'https://dashboard.stripe.com/apikeys',
    steps: [
      {
        en: 'Open Stripe › Developers › API keys and click Create restricted key.',
        'pt-BR': 'Abra Stripe › Desenvolvedores › Chaves de API e clique em Criar chave restrita.',
      },
      {
        en: 'Name it Octadash and set Read on Charges, Disputes, Invoices, Subscriptions, Products and Balance. Leave everything else at None.',
        'pt-BR':
          'Dê o nome Octadash e marque Leitura em Cobranças (Charges), Contestações (Disputes), Faturas (Invoices), Assinaturas, Produtos e Saldo (Balance). Deixe o resto em Nenhum.',
      },
      {
        en: 'Create it and copy the key, which starts with rk_live_.',
        'pt-BR': 'Crie e copie a chave, que começa com rk_live_.',
      },
    ],
  },
  webhookGuide: {
    url: 'https://dashboard.stripe.com/workbench',
    steps: [
      {
        en: 'Open Stripe › Workbench › Webhooks and click Add destination.',
        'pt-BR': 'Abra Stripe › Workbench › Webhooks e clique em Adicionar destino.',
      },
      {
        en: 'Pick the events charge.* and customer.subscription.*, then Webhook endpoint.',
        'pt-BR':
          'Escolha os eventos charge.* e customer.subscription.*, depois Endpoint de webhook.',
      },
      {
        en: 'Paste the webhook URL below and create it. Copy its signing secret (whsec_...) into the field below.',
        'pt-BR':
          'Cole a URL do webhook abaixo e crie. Copie o segredo de assinatura (whsec_...) para o campo abaixo.',
      },
    ],
  },
  hasProducts: true,

  async check(config, ctx) {
    if (/^sk_/.test(config.key))
      return {
        ok: false,
        message: 'This is a secret key, which can charge and refund. Use a restricted key.',
      }
    try {
      await get(config, ctx, `/charges?limit=1&${CHARGE_EXPAND}`)
      await get(config, ctx, '/subscriptions?limit=1&status=all')
      return { ok: true }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  },

  async products(config, ctx) {
    const out: { id: string; name: string }[] = []
    let after = ''
    for (let page = 0; page < 20; page++) {
      const list = await get<StripeList<{ id: string; name: string }>>(
        config,
        ctx,
        `/products?limit=100${after ? `&starting_after=${after}` : ''}`,
      )
      out.push(...list.data.map((p) => ({ id: p.id, name: p.name })))
      if (!list.has_more || list.data.length === 0) break
      after = list.data[list.data.length - 1]?.id ?? ''
    }
    return out
  },

  async balance(config, ctx) {
    const b = await get<{
      available: { amount: number; currency: string }[]
      pending: { amount: number; currency: string }[]
    }>(config, ctx, '/balance')
    const of = (list: { amount: number; currency: string }[]) =>
      list.map((x) => ({ currency: x.currency.toUpperCase(), amount: x.amount }))
    return { available: of(b.available ?? []), incoming: of(b.pending ?? []) }
  },

  async *payments(config, ctx, since) {
    let after = ''
    for (;;) {
      const list = await get<StripeList<StripeCharge>>(
        config,
        ctx,
        `/charges?limit=100&created[gte]=${Math.floor(since.getTime() / 1000)}&${CHARGE_EXPAND}${after ? `&starting_after=${after}` : ''}`,
      )
      if (list.data.length > 0)
        yield await Promise.all(list.data.map((c) => withDispute(config, ctx, c)))
      if (!list.has_more || list.data.length === 0) return
      after = list.data[list.data.length - 1]?.id ?? ''
    }
  },

  async *subscriptions(config, ctx) {
    let after = ''
    for (;;) {
      const list = await get<StripeList<StripeSubscription>>(
        config,
        ctx,
        `/subscriptions?limit=100&status=all${after ? `&starting_after=${after}` : ''}`,
      )
      const page = list.data.map(stripeSubscription).filter((s) => s !== null)
      if (page.length > 0) yield page
      if (!list.has_more || list.data.length === 0) return
      after = list.data[list.data.length - 1]?.id ?? ''
    }
  },

  async webhook(input, config, ctx) {
    if (!config.webhookSecret) throw new WebhookSignatureError('no signing secret saved')
    verifyStripeSignature(
      input.body,
      input.headers.get('stripe-signature'),
      config.webhookSecret,
      input.received,
    )
    const event = JSON.parse(input.body) as { type: string; data: { object: { id: string } } }
    // The event's charge is not expanded: read it again for its invoice and fee.
    const chargeOf = (id: string) =>
      get<StripeCharge>(
        config,
        ctx,
        `/charges/${encodeURIComponent(id)}?expand[]=invoice&expand[]=balance_transaction`,
      )
    if (event.type.startsWith('charge.dispute.')) {
      const dispute = event.data.object as unknown as StripeDispute
      const charge = await chargeOf(dispute.charge)
      return { payments: [stripePayment(charge, dispute)], subscriptions: [] }
    }
    if (event.type.startsWith('charge.')) {
      const charge = await chargeOf(event.data.object.id)
      return { payments: [await withDispute(config, ctx, charge)], subscriptions: [] }
    }
    if (event.type.startsWith('customer.subscription.')) {
      const subscription = stripeSubscription(event.data.object as StripeSubscription)
      return { payments: [], subscriptions: subscription ? [subscription] : [] }
    }
    return { payments: [], subscriptions: [] }
  },
}
