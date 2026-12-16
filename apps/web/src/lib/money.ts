import { type PeriodChoice, type Preset, parseChoice, setChoice } from './period'

/**
 * The Money pages, as closed in the Money canvas: Traffic's periods and the
 * number the chart shows, kept in the address.
 */

export const MONEY_DEFAULT: Preset = '30d'

/** Numbers the chart can draw; the others are shares or counts for the period. */
export const MONEY_METRICS = ['revenue', 'mrr'] as const
export type MoneyMetric = (typeof MONEY_METRICS)[number]

export interface MoneyState {
  period: PeriodChoice
  metric: MoneyMetric
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export function parseMoneyState(search: Record<string, string | string[] | undefined>): MoneyState {
  const metric = one(search.metric)
  return {
    period: parseChoice(search, MONEY_DEFAULT),
    metric: MONEY_METRICS.find((m) => m === metric) ?? 'revenue',
  }
}

export function moneyHref(path: string, state: MoneyState, change: Partial<MoneyState>): string {
  const next = { ...state, ...change }
  const params = new URLSearchParams()
  setChoice(params, next.period, MONEY_DEFAULT)
  if (next.metric !== 'revenue') params.set('metric', next.metric)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

/** Shared with the worker's alerts and daily summary, so every screen and message agrees. */
export { digitsOf, formatMoney } from '@octadash/core/money'

/** A share as a whole percent, or null without a base. */
export function shareOf(part: number, whole: number): number | null {
  return whole > 0 ? (part / whole) * 100 : null
}

/** Percent points between two shares, rounded to one decimal; null when either is missing. */
export function pointsBetween(now: number | null, before: number | null): number | null {
  if (now === null || before === null) return null
  return Math.round((now - before) * 10) / 10
}

/** Webhook tokens: 32 hex characters, made by the page and kept by the connection. */
export function isWebhookToken(value: string): boolean {
  return /^[a-f0-9]{32}$/.test(value)
}

/**
 * How a scope is paid for: subscriptions only, one purchase at a time (one-off
 * sales, credit packs), or both. Read from what was sold in the last year, so
 * it changes by itself when a product starts selling plans.
 */
export type MoneyModel = 'recurring' | 'oneOff' | 'mixed'

export function modelOf(kinds: { recurring: boolean; oneOff: boolean }[]): MoneyModel {
  const recurring = kinds.some((k) => k.recurring)
  const oneOff = kinds.some((k) => k.oneOff)
  if (oneOff && !recurring) return 'oneOff'
  if (oneOff && recurring) return 'mixed'
  return 'recurring'
}
