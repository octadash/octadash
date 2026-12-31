import type { IntegrationContext, LocalizedText, SetupGuide, TestResult } from '../types'

/**
 * What Money reads from a payment gateway, the same for every gateway.
 * Amounts are integers in the currency's minor unit (cents), as the gateways
 * send them; nothing is converted here.
 */

/** paid: money in. failed: a charge the bank or gateway refused. overdue: a bill not paid by its date. */
export type PaymentStatus = 'paid' | 'failed' | 'pending' | 'overdue' | 'refunded' | 'canceled'

export interface MoneyPayment {
  /** The gateway's id: ch_..., pay_..., txn_... */
  id: string
  status: PaymentStatus
  /** Charged, in minor units. */
  amount: number
  /** Given back, in minor units (0 when nothing was). */
  refunded: number
  /** The gateway's fee, in minor units; null when the gateway does not say. */
  fee: number | null
  /**
   * The tax the customer paid with it (VAT, sales tax), collected for the
   * government and not revenue, in minor units. Paddle's `totals.tax`, a
   * Stripe invoice's taxes, RevenueCat's share of the store price. Absent or
   * null when the gateway does not say (Asaas): the payment counts whole.
   */
  tax?: number | null
  /** ISO 4217, upper case. */
  currency: string
  /** card, pix, boleto, paypal... lower case; '' when unknown. */
  method: string
  /** The gateway's customer id ('' when none). Stored only as a hash. */
  customer: string
  subscriptionId: string
  /** When the charge happened (paid, failed or was created). */
  at: Date
  /** Why it failed, as the gateway says it ('' when it did not). */
  failure: string
  /** Gateway product ids in it, for "Only these products". */
  products: string[]
  /** The `product` metadata (Stripe), custom data (Paddle) or external reference (Asaas, AbacatePay without the metadata). */
  tag: string
  /** The gateway's app the payment came from (RevenueCat's app id), for "By app". */
  app?: string
  /**
   * A chargeback on it: open while the bank decides, won when the money came
   * back, lost when it did not. Absent when there was none.
   */
  dispute?: PaymentDispute
  /** The plan, for "By plan": the gateway's plan id; the first product when absent. */
  plan?: string
  /** ISO 3166 code of the buyer's country (BR, US), when the gateway says. */
  country?: string
}

export type PaymentDispute = 'open' | 'won' | 'lost'

export type SubscriptionStatus = 'active' | 'trialing' | 'past_due' | 'paused' | 'canceled'

export interface MoneySubscription {
  id: string
  status: SubscriptionStatus
  /**
   * What it adds to MRR: the price per month, in minor units. null when this
   * read does not say it (a RevenueCat event without a price): the last price
   * Octadash saw stays.
   */
  mrr: number | null
  currency: string
  customer: string
  startedAt: Date
  canceledAt: Date | null
  /**
   * When its free trial ends or ended; null when it had none, absent when this
   * read does not say (the last one seen stays).
   */
  trialEnd?: Date | null
  /**
   * Why it ended, when the gateway says: voluntary (the customer canceled) or
   * involuntary (a payment failed). Money infers it from failed charges when not.
   */
  endReason?: 'voluntary' | 'involuntary'
  /**
   * The reason the gateway gives for the end, lower case: Stripe's cancellation
   * feedback (too_expensive, unused...), RevenueCat's expiration reason
   * (unsubscribe, billing_error...). Absent when it gives none.
   */
  cancelReason?: string
  /** The plan, for "By plan": the gateway's plan id; the first product when absent. */
  plan?: string
  /** The store it is sold in, for RevenueCat (app_store, play_store...). */
  store?: string
  products: string[]
  tag: string
  /** The gateway's app (RevenueCat's app id), for "By app". */
  app?: string
}

export interface GatewayProduct {
  id: string
  name: string
  /** An app sold on Apple's stores (RevenueCat): its bundle id, to match App Store Connect's. */
  appleBundleId?: string
}

/** What a webhook brought, already in Money's shape. */
export interface WebhookResult {
  payments: MoneyPayment[]
  subscriptions: MoneySubscription[]
  /** The gateway's id for the event, so a retry replaces it; a hash of the body when absent. */
  eventId?: string
  /** What was learned when it arrived, kept with it for `replay` (a subscription's start). */
  facts?: Record<string, unknown>
}

/** What the account holds at the gateway now, per currency, in minor units. */
export interface GatewayBalance {
  /** Money that can be paid out now. */
  available: { currency: string; amount: number }[]
  /** Paid by the customer but not yet available: card charges waiting to be credited. */
  incoming: { currency: string; amount: number; count?: number }[]
}

export interface MoneyConfig {
  /** The read-only key. */
  key: string
  /** Webhook signing secret (Stripe, Paddle) or the token sent with it (Asaas, AbacatePay, RevenueCat). */
  webhookSecret?: string
}

export interface WebhookInput {
  /** The body exactly as it arrived; signatures are over these bytes. */
  body: string
  headers: Headers
  /** When it arrived. */
  received: Date
}

/**
 * A payment gateway Money reads from. Read-only by contract: no method
 * charges, refunds or changes anything at the gateway.
 */
export interface MoneyGateway {
  /** Stored in the database; never renamed. */
  id: 'stripe' | 'asaas' | 'abacatepay' | 'paddle' | 'revenuecat'
  name: string
  /** What the key looks like, for the form. */
  keyPlaceholder: string
  /** Which permissions the key needs, for the "i" next to it. */
  keyHelp: LocalizedText
  /** Where the key is made and how. */
  keyGuide: SetupGuide
  /** Where the webhook is added and how, when it is added by hand. */
  webhookGuide: SetupGuide
  /**
   * Adds the webhook in the gateway with the key itself, when the key can
   * (an Asaas key can do everything, an AbacatePay key may have the webhook
   * permission): nothing to do by hand. A webhook with
   * the same URL is updated instead of added twice.
   */
  createWebhook?(
    config: MoneyConfig,
    input: { url: string; token: string; email: string; name: string },
    ctx: IntegrationContext,
  ): Promise<{ id: string }>
  /** Whether payments can be split by the gateway's products. */
  hasProducts: boolean
  /**
   * Payments arrive only by webhook: the gateway's API has no list of past
   * payments (RevenueCat), so there is no import or 5-minute read.
   */
  webhookOnly?: boolean
  /** Checks the key reads what Money needs. */
  check(config: MoneyConfig, ctx: IntegrationContext): Promise<TestResult>
  products(config: MoneyConfig, ctx: IntegrationContext): Promise<GatewayProduct[]>
  /**
   * The apps of the account, when one key serves several (RevenueCat: one
   * project, an app per store and app), for "By app": a product takes every
   * payment of its apps, new plans included.
   */
  apps?(config: MoneyConfig, ctx: IntegrationContext): Promise<GatewayProduct[]>
  /**
   * The account's balance now: available and on its way. Only gateways whose
   * read-only key can see it (Stripe's Balance read, Asaas's finance read,
   * AbacatePay's STORE:READ).
   */
  balance?(config: MoneyConfig, ctx: IntegrationContext): Promise<GatewayBalance>
  /** Payments created since `since`, a page at a time. */
  payments(
    config: MoneyConfig,
    ctx: IntegrationContext,
    since: Date,
  ): AsyncGenerator<MoneyPayment[], void, undefined>
  /** Every subscription the account has, a page at a time. */
  subscriptions(
    config: MoneyConfig,
    ctx: IntegrationContext,
  ): AsyncGenerator<MoneySubscription[], void, undefined>
  /**
   * Checks a webhook's signature and turns it into payments and
   * subscriptions. Throws `WebhookSignatureError` when the signature is wrong;
   * returns empty lists for events Money does not use.
   */
  webhook(input: WebhookInput, config: MoneyConfig, ctx: IntegrationContext): Promise<WebhookResult>
  /**
   * A webhook kept earlier, read again without checks or calls, with the
   * facts it was kept with. Only for `webhookOnly` gateways, whose payments
   * cannot be read again from their API.
   */
  replay?(body: string, facts: Record<string, unknown>): WebhookResult
}

export class WebhookSignatureError extends Error {
  constructor(message = 'bad webhook signature') {
    super(message)
    this.name = 'WebhookSignatureError'
  }
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'GatewayError'
  }
}
