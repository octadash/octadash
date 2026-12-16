import { formatMoney } from '@octadash/core/money'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { customerHref } from '@/lib/customers'
import { checkoutPages, unprofitableCustomers } from '@/lib/money-signals'

/**
 * What a diagnosis crossing Money names, under its summary: the customers
 * who cost more than they pay, the buying pages that failed, or where to see
 * the customers who paid and were not seen.
 */
export async function MoneySignalDetails({
  kind,
  data,
  slug,
  locale,
}: {
  kind: string
  data: Record<string, unknown>
  slug: string
  locale: string
}) {
  if (kind !== 'paid_not_seen' && kind !== 'checkout_errors' && kind !== 'customer_unprofitable')
    return null
  const t = await getTranslations('emergency.moneySignal')
  const currency = typeof data.currency === 'string' ? data.currency : 'USD'
  const customers = kind === 'customer_unprofitable' ? unprofitableCustomers(data) : []
  const pages = kind === 'checkout_errors' ? checkoutPages(data) : []
  return (
    <section
      aria-labelledby="money-signal-title"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <h2 id="money-signal-title" className="font-semibold">
        {t(`${kind}.title`)}
      </h2>
      <p className="text-sm text-muted-foreground">{t(`${kind}.hint`)}</p>
      {customers.length > 0 && (
        <ul className="flex flex-col gap-2">
          {customers.map((c) => (
            <li key={c.id} className="flex flex-col gap-0.5 text-sm">
              <Link
                href={customerHref(slug, c.id)}
                className="font-medium break-all text-brand underline underline-offset-4"
              >
                {c.id}
              </Link>
              <span className="text-muted-foreground">
                {t('customer_unprofitable.line', {
                  cost: formatMoney(c.cost, currency, locale),
                  revenue: formatMoney(c.revenue, currency, locale),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {pages.length > 0 && (
        <ul className="flex flex-col gap-1">
          {pages.map((page) => (
            <li key={page} className="font-mono text-xs break-all text-muted-foreground">
              {page}
            </li>
          ))}
        </ul>
      )}
      <Link
        href={
          kind === 'paid_not_seen'
            ? `/p/${slug}/money`
            : kind === 'checkout_errors'
              ? `/p/${slug}/errors`
              : `/p/${slug}/costs`
        }
        className="text-sm text-brand underline underline-offset-4"
      >
        {t(`${kind}.link`)}
      </Link>
    </section>
  )
}
