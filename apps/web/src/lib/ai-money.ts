/**
 * Millionths of a US dollar as money: cents always, and the digits a small
 * AI cost needs (US$ 0.000123), never rounded away to zero.
 */
export function usdMicros(micros: number, locale: string): string {
  const dollars = micros / 1_000_000
  const digits =
    dollars === 0 || dollars >= 0.01 ? 2 : Math.min(6, Math.ceil(-Math.log10(dollars)) + 2)
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }).format(dollars)
}
