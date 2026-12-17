import { formatMoney } from '@octadash/core/money'

/**
 * What the emergency page says for the diagnoses that cross Money with
 * another area (paid and not seen, errors on the buying path, customers who
 * cost more than they pay), from what the worker saved. Null for any other
 * kind. Always "may": a diagnosis, never a cause.
 */
export function moneySignalSummary(
  kind: string,
  data: Record<string, unknown>,
  t: (key: string, values: Record<string, string | number>) => string,
  locale: string,
): string | null {
  const num = (key: string) => (typeof data[key] === 'number' ? (data[key] as number) : 0)
  if (kind === 'paid_not_seen')
    return t('summary.paidNotSeen', {
      count: num('count'),
      total: num('total'),
      usual: num('usual'),
    })
  if (kind === 'checkout_errors')
    return t('summary.checkoutErrors', {
      people: num('count'),
      hours: num('hours') || 6,
      sales: num('total'),
      expected: num('expected'),
    })
  if (kind === 'customer_unprofitable') {
    const currency = typeof data.currency === 'string' ? data.currency : 'USD'
    return t('summary.customerUnprofitable', {
      count: num('count'),
      cost: formatMoney(num('cost'), currency, locale),
      revenue: formatMoney(num('revenue'), currency, locale),
    })
  }
  return null
}

/** The customers a "cost more than they pay" signal named, as saved. */
export function unprofitableCustomers(data: Record<string, unknown>) {
  if (!Array.isArray(data.customers)) return []
  return (data.customers as unknown[]).flatMap((c) => {
    if (typeof c !== 'object' || c === null) return []
    const row = c as Record<string, unknown>
    if (typeof row.id !== 'string') return []
    return [
      {
        id: row.id,
        cost: typeof row.cost === 'number' ? row.cost : 0,
        revenue: typeof row.revenue === 'number' ? row.revenue : 0,
      },
    ]
  })
}

/** The pages a buying-path signal named, as saved. */
export function checkoutPages(data: Record<string, unknown>): string[] {
  return Array.isArray(data.pages)
    ? (data.pages as unknown[]).filter((p): p is string => typeof p === 'string' && p !== '')
    : []
}
