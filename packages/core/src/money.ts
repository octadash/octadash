/**
 * Money as people read it, the same in the panel, alerts and the daily
 * summary: never rounded to whole units, and never to zero. "R$ 7,90" stays
 * R$ 7,90, and less than one cent shows the digits it needs ("US$ 0,0035").
 */

/** Digits after the point of a currency: 2 for USD, 0 for JPY. */
export function digitsOf(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    )
  } catch {
    return 2
  }
}

/**
 * "$41,820.00" or "R$ 129,90": minor units (cents) in a currency, never
 * rounded to whole units. Less than one minor unit shows the digits it needs:
 * "R$ 0,0035", up to six more.
 */
export function formatMoney(minor: number, currency: string, locale: string): string {
  const digits = digitsOf(currency)
  const major = minor / 10 ** digits
  const tiny = major !== 0 && Math.abs(minor) < 1
  const extra = tiny ? Math.min(6, Math.ceil(-Math.log10(Math.abs(minor))) + 1) : 0
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    maximumFractionDigits: digits + extra,
    minimumFractionDigits: digits,
  }).format(major)
}
