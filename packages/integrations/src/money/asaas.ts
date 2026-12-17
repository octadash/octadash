import type { IntegrationContext } from '../types'
import { getJson, perMonth, requestJson, sameText, toMinor } from './shared'
import {
  type MoneyConfig,
  type MoneyGateway,
  type MoneyPayment,
  type MoneySubscription,
  type PaymentDispute,
  type PaymentStatus,
  WebhookSignatureError,
} from './types'

/** Asaas works in reais and in Brasília time, which has no daylight saving since 2019. */
const ZONE = '-03:00'
const PAGE = 100

export interface AsaasPayment {
  id: string
  customer: string
  subscription?: string | null
  value: number
  netValue?: number | null
  billingType: string
  status: string
  dateCreated: string
  paymentDate?: string | null
  confirmedDate?: string | null
  externalReference?: string | null
  deleted?: boolean
}

export interface AsaasSubscription {
  id: string
  customer: string
  value: number
  cycle: string
  status: string
  dateCreated: string
  /** What the seller wrote for it ("Plano Pro"): Asaas has no plan list, so it is the plan. */
  description?: string | null
  externalReference?: string | null
  deleted?: boolean
}

interface AsaasList<T> {
  data: T[]
  hasMore: boolean
}

/** The events Money reads: every change to a payment or a subscription. */
export const ASAAS_EVENTS = [
  'PAYMENT_CREATED',
  'PAYMENT_UPDATED',
  'PAYMENT_AUTHORIZED',
  'PAYMENT_CONFIRMED',
  'PAYMENT_RECEIVED',
  'PAYMENT_ANTICIPATED',
  'PAYMENT_OVERDUE',
  'PAYMENT_DELETED',
  'PAYMENT_RESTORED',
  'PAYMENT_REFUNDED',
  'PAYMENT_PARTIALLY_REFUNDED',
  'PAYMENT_REFUND_IN_PROGRESS',
  'PAYMENT_RECEIVED_IN_CASH_UNDONE',
  'PAYMENT_CHARGEBACK_REQUESTED',
  'PAYMENT_CHARGEBACK_DISPUTE',
  'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
  'PAYMENT_AWAITING_RISK_ANALYSIS',
  'PAYMENT_APPROVED_BY_RISK_ANALYSIS',
  'PAYMENT_REPROVED_BY_RISK_ANALYSIS',
  'SUBSCRIPTION_CREATED',
  'SUBSCRIPTION_UPDATED',
  'SUBSCRIPTION_INACTIVATED',
  'SUBSCRIPTION_DELETED',
]

/** Production keys start with $aact_prod_, sandbox keys with $aact_hmlg_. */
export function asaasBase(key: string): string {
  return key.includes('_hmlg_') ? 'https://api-sandbox.asaas.com/v3' : 'https://api.asaas.com/v3'
}

const get = <T>(config: MoneyConfig, ctx: IntegrationContext, path: string) =>
  getJson<T>(ctx, `${asaasBase(config.key)}${path}`, {
    access_token: config.key,
    'user-agent': 'Octadash',
  })

const STATUS: Record<string, PaymentStatus> = {
  RECEIVED: 'paid',
  CONFIRMED: 'paid',
  RECEIVED_IN_CASH: 'paid',
  PENDING: 'pending',
  AWAITING_RISK_ANALYSIS: 'pending',
  OVERDUE: 'overdue',
  REFUNDED: 'refunded',
  REFUND_REQUESTED: 'refunded',
  REFUND_IN_PROGRESS: 'refunded',
  CHARGEBACK_REQUESTED: 'refunded',
  CHARGEBACK_DISPUTE: 'refunded',
  AWAITING_CHARGEBACK_REVERSAL: 'refunded',
  REPROVED_BY_RISK_ANALYSIS: 'failed',
}

/** The day in Brasília of a moment: "2026-11-28". */
const brDay = (date: Date) => new Date(date.getTime() - 3 * 3_600_000).toISOString().slice(0, 10)

/** A date ("2026-11-28") or date and time ("2026-11-28 14:30:00") in Brasília time. */
export function asaasTime(value: string): Date {
  const [day, time = '12:00:00'] = value.trim().split(' ')
  return new Date(`${day}T${time}${ZONE}`)
}

export function asaasPayment(p: AsaasPayment, event?: { name: string; at: Date }): MoneyPayment {
  let status = STATUS[p.status] ?? 'pending'
  if (p.deleted) status = 'canceled'
  // A refused card does not change the payment's status; the event says it.
  if (event?.name === 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED') status = 'failed'
  const amount = toMinor(p.value, 'BRL')
  const day = (p.confirmedDate ?? p.paymentDate ?? p.dateCreated).slice(0, 10)
  return {
    id: p.id,
    status,
    amount,
    refunded: status === 'refunded' ? amount : 0,
    fee: p.netValue == null ? null : amount - toMinor(p.netValue, 'BRL'),
    currency: 'BRL',
    method: p.billingType
      .toLowerCase()
      .replace('credit_card', 'card')
      .replace('debit_card', 'card'),
    customer: p.customer,
    subscriptionId: p.subscription ?? '',
    // The list gives only the day; a webhook gives the moment.
    at: event && brDay(event.at) === day ? event.at : asaasTime(day),
    failure: status === 'failed' ? (event?.name ?? p.status) : '',
    products: [],
    tag: p.externalReference ?? '',
    ...(DISPUTE[p.status] ? { dispute: DISPUTE[p.status] } : {}),
    // Asaas charges in reais, in Brazil.
    country: 'BR',
  }
}

/**
 * Chargebacks: open while the card network decides; won while Asaas waits to
 * get the money back (still counted as given back until the payment is
 * received again).
 */
const DISPUTE: Record<string, PaymentDispute> = {
  CHARGEBACK_REQUESTED: 'open',
  CHARGEBACK_DISPUTE: 'open',
  AWAITING_CHARGEBACK_REVERSAL: 'won',
}

const CYCLES: Record<string, [string, number]> = {
  WEEKLY: ['week', 1],
  BIWEEKLY: ['week', 2],
  MONTHLY: ['month', 1],
  BIMONTHLY: ['month', 2],
  QUARTERLY: ['month', 3],
  SEMIANNUALLY: ['month', 6],
  YEARLY: ['year', 1],
}

export function asaasSubscription(s: AsaasSubscription, seen: Date): MoneySubscription {
  const [interval, count] = CYCLES[s.cycle] ?? ['month', 1]
  const canceled = s.deleted || s.status !== 'ACTIVE'
  return {
    id: s.id,
    status: canceled ? 'canceled' : 'active',
    mrr: perMonth(toMinor(s.value, 'BRL'), interval, count),
    currency: 'BRL',
    customer: s.customer,
    startedAt: asaasTime(s.dateCreated),
    // Asaas does not say when it ended: the first time Octadash saw it ended.
    canceledAt: canceled ? seen : null,
    ...(s.description?.trim() ? { plan: s.description.trim().slice(0, 100) } : {}),
    products: [],
    tag: s.externalReference ?? '',
  }
}

export const asaas: MoneyGateway = {
  id: 'asaas',
  name: 'Asaas',
  keyPlaceholder: '$aact_prod_...',
  keyHelp: {
    en: 'Octadash only reads payments and subscriptions, and adds its own webhook once so payments show in seconds. Asaas keys can also create charges, so make one just for Octadash in Asaas › Integrations › API keys, and delete it to cut access. The key is stored encrypted and never comes back to the browser.',
    'pt-BR':
      'O Octadash só lê cobranças e assinaturas, e cria uma vez o próprio webhook para os pagamentos aparecerem em segundos. As chaves do Asaas também podem criar cobranças, então crie uma só para o Octadash em Asaas › Integrações › Chaves de API, e apague-a para cortar o acesso. A chave fica guardada criptografada e nunca volta para o navegador.',
  },
  keyGuide: {
    url: 'https://www.asaas.com/customerApiAccessToken/index',
    steps: [
      {
        en: 'Open Asaas › Integrations › API keys, in the browser (the app does not show it).',
        'pt-BR':
          'Abra Asaas › Integrações › Chaves de API, no navegador (o aplicativo não mostra).',
      },
      {
        en: 'Click Generate API key and name it Octadash, so you know which one to delete later.',
        'pt-BR':
          'Clique em Gerar chave de API e dê o nome Octadash, para saber qual apagar depois.',
      },
      {
        en: 'Copy it right away: Asaas shows it only once. It starts with $aact_prod_.',
        'pt-BR': 'Copie na hora: o Asaas mostra a chave uma vez só. Ela começa com $aact_prod_.',
      },
    ],
  },
  webhookGuide: {
    url: 'https://www.asaas.com/customerApiAccessToken/index',
    steps: [
      {
        en: 'Open Asaas › Integrations › Webhooks and click Create webhook.',
        'pt-BR': 'Abra Asaas › Integrações › Webhooks e clique em Criar Webhook.',
      },
      {
        en: 'Paste the webhook URL and the access token below, with your e-mail for alerts.',
        'pt-BR': 'Cole a URL do webhook e o token de acesso abaixo, com o seu e-mail para avisos.',
      },
      {
        en: 'Tick the payment (cobranças) and subscription events, and save.',
        'pt-BR': 'Marque os eventos de cobranças e de assinaturas, e salve.',
      },
    ],
  },
  async createWebhook(config, input, ctx) {
    const base = asaasBase(config.key)
    const headers = { access_token: config.key, 'user-agent': 'Octadash' }
    const body = {
      name: input.name,
      url: input.url,
      email: input.email,
      enabled: true,
      interrupted: false,
      apiVersion: 3,
      authToken: input.token,
      sendType: 'NON_SEQUENTIALLY',
      events: ASAAS_EVENTS,
    }
    // An account holds up to 10 webhooks: the same URL is updated, not added again.
    const list = await requestJson<{ data: { id: string; url: string }[] }>(
      ctx,
      `${base}/webhooks?limit=100`,
      headers,
    )
    const same = list.data.find((w) => w.url === input.url)
    const saved = await requestJson<{ id: string }>(
      ctx,
      same ? `${base}/webhooks/${same.id}` : `${base}/webhooks`,
      headers,
      { method: same ? 'PUT' : 'POST', body },
    )
    return { id: saved.id }
  },
  hasProducts: false,

  async check(config, ctx) {
    try {
      await get(config, ctx, '/payments?limit=1')
      await get(config, ctx, '/subscriptions?limit=1')
      return { ok: true }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  },

  async products() {
    return []
  },

  async balance(config, ctx) {
    const [b, confirmed] = await Promise.all([
      get<{ balance: number }>(config, ctx, '/finance/balance'),
      get<{ quantity: number; value: number; netValue: number }>(
        config,
        ctx,
        '/finance/payment/statistics?status=CONFIRMED',
      ),
    ])
    return {
      available: [{ currency: 'BRL', amount: toMinor(b.balance ?? 0, 'BRL') }],
      // Confirmed: paid by card and waiting to be credited, net of Asaas's fee.
      incoming: [
        {
          currency: 'BRL',
          amount: toMinor(confirmed.netValue ?? 0, 'BRL'),
          count: confirmed.quantity ?? 0,
        },
      ],
    }
  },

  async *payments(config, ctx, since) {
    for (let offset = 0; ; offset += PAGE) {
      const list = await get<AsaasList<AsaasPayment>>(
        config,
        ctx,
        `/payments?limit=${PAGE}&offset=${offset}&dateCreated%5Bge%5D=${brDay(since)}`,
      )
      if (list.data.length > 0) yield list.data.map((p) => asaasPayment(p))
      if (!list.hasMore || list.data.length === 0) return
    }
  },

  async *subscriptions(config, ctx) {
    const seen = new Date()
    for (let offset = 0; ; offset += PAGE) {
      const list = await get<AsaasList<AsaasSubscription>>(
        config,
        ctx,
        `/subscriptions?limit=${PAGE}&offset=${offset}`,
      )
      if (list.data.length > 0) yield list.data.map((s) => asaasSubscription(s, seen))
      if (!list.hasMore || list.data.length === 0) return
    }
  },

  async webhook(input, config) {
    const token = input.headers.get('asaas-access-token')
    if (!config.webhookSecret || !token || !sameText(token, config.webhookSecret))
      throw new WebhookSignatureError()
    const event = JSON.parse(input.body) as {
      event: string
      dateCreated?: string
      payment?: AsaasPayment
      subscription?: AsaasSubscription
    }
    const at = event.dateCreated ? asaasTime(event.dateCreated) : input.received
    if (event.payment && event.event.startsWith('PAYMENT_'))
      return {
        payments: [asaasPayment(event.payment, { name: event.event, at })],
        subscriptions: [],
      }
    if (event.subscription && event.event.startsWith('SUBSCRIPTION_'))
      return { payments: [], subscriptions: [asaasSubscription(event.subscription, at)] }
    return { payments: [], subscriptions: [] }
  },
}
