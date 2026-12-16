/**
 * Store sales on screen. Amounts arrive as exact decimal strings and are
 * formatted as they are: cents always, more digits only when the store sent
 * them, never rounded, never added across currencies.
 */

export const STORE_PERIODS = [7, 30, 90] as const
export type StorePeriod = (typeof STORE_PERIODS)[number]

export function storePeriod(value: unknown): StorePeriod {
  const asked = Number(Array.isArray(value) ? value[0] : value)
  return STORE_PERIODS.find((d) => d === asked) ?? 30
}

/** "R$ 1.234,56" for ("1234.56", "BRL"); a plain number when the store sent no currency. */
export function formatAmount(value: string, currency: string, locale: string): string {
  const digits = Math.min(4, Math.max(2, (value.split('.')[1] ?? '').replace(/0+$/, '').length))
  const options: Intl.NumberFormatOptions = {
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }
  // Intl formats a decimal string exactly; a number would lose digits past 15.
  const exact = value as unknown as number
  if (!currency) return new Intl.NumberFormat(locale, options).format(exact)
  try {
    return new Intl.NumberFormat(locale, { ...options, style: 'currency', currency }).format(exact)
  } catch {
    return `${new Intl.NumberFormat(locale, options).format(exact)} ${currency}`
  }
}

/** Whole percent of a part, or null without a whole: "no visits" is not 0%. */
export function percentOf(part: number, whole: number): number | null {
  if (whole <= 0) return null
  return Math.round((part / whole) * 1000) / 10
}
