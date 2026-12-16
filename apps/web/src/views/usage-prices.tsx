import { getOrganizationSettings, listUsagePrices, termsOn, usageCostItems } from '@octadash/db'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Badge } from '@/components/ui/badge'
import { UsagePriceDialog } from '@/components/usage-price-dialog'
import { digitsOf, formatMoney } from '@/lib/money'
import { dayIn } from '@/lib/period'
import { usagePriceFormValue } from '@/lib/usage-prices'
import { services } from '@/server/context'
import { listProjects } from '@/server/visible'

/**
 * Prices and free tiers on Set up Costs: the terms that cover this product,
 * each in one line, with "New price" and "Edit" in a dialog. The numbers come
 * from the provider's price list, typed here or set by an AI app through MCP.
 */
export async function UsagePricesCard({
  orgId,
  project,
  manager,
}: {
  orgId: string
  project: { id: string; slug: string; name: string }
  manager: boolean
}) {
  const { db, clickhouse } = services()
  const [prices, projects, settings, t, locale, format] = await Promise.all([
    listUsagePrices(db, orgId),
    listProjects(db, orgId),
    getOrganizationSettings(db, orgId),
    getTranslations('usagePrices'),
    getLocale(),
    getFormatter(),
  ])
  const today = dayIn(new Date(), settings.timeZone)
  const mine = prices.filter((p) => p.products.length === 0 || p.products.includes(project.id))
  const seen = manager
    ? await usageCostItems(clickhouse, {
        orgId,
        projectIds: projects.map((p) => p.id),
        from: new Date(Date.now() - 90 * 86_400_000),
        to: new Date(),
      }).catch(() => [])
    : []
  const providers = [...new Set(seen.map((r) => r.provider))].sort()
  const items = [...new Set(seen.map((r) => r.item).filter(Boolean))].sort()
  const names = new Map(projects.map((p) => [p.id, p.name]))
  const number = (n: number) => format.number(n, { maximumFractionDigits: 6 })
  const priceText = (n: number, currency: string) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 9 }).format(
      n,
    )

  return (
    <section
      id="prices"
      aria-labelledby="prices-title"
      className="flex scroll-mt-20 flex-col gap-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="prices-title" className="flex items-center gap-1 font-medium">
          {t('title')}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </h2>
        {manager && (
          <UsagePriceDialog
            slug={project.slug}
            product={project.name}
            projectId={project.id}
            products={projects.map((p) => ({ id: p.id, name: p.name }))}
            providers={providers}
            items={items}
          />
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t('hint')}</p>
      {mine.length === 0 ? (
        <p className="text-sm text-muted-foreground">{manager ? t('empty') : t('emptyMember')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {mine.map((price) => {
            const terms = termsOn(price, today)
            if (!terms) return null
            const name = [price.provider, price.item || t('everyItem')].join(' · ')
            const others = price.products.filter((id) => id !== project.id)
            const parts = [
              terms.unitPrice !== null
                ? t('unitPrice', { price: priceText(terms.unitPrice, terms.currency) })
                : t('appPrice'),
              terms.freeQuantity ? t('freeQuantity', { count: number(terms.freeQuantity) }) : null,
              terms.freeAmount
                ? t('freeAmount', {
                    amount: formatMoney(
                      terms.freeAmount * 10 ** digitsOf(terms.currency),
                      terms.currency,
                      locale,
                    ),
                  })
                : null,
              t('resets', { day: terms.resetDay }),
            ].filter(Boolean)
            return (
              <li key={price.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {name}
                    {price.account && <Badge variant="secondary">{price.account}</Badge>}
                    {price.products.length === 0 && (
                      <Badge variant="outline">{t('everyProduct')}</Badge>
                    )}
                  </span>
                  <span className="text-xs break-words text-muted-foreground">
                    {parts.join(' · ')}
                  </span>
                  {others.length > 0 && (
                    <span className="text-xs text-muted-foreground">
                      {t('shared', {
                        products: format.list(
                          others.map((id) => names.get(id) ?? ''),
                          { type: 'conjunction' },
                        ),
                      })}
                    </span>
                  )}
                  {price.versions.length > 1 && (
                    <span className="text-xs text-muted-foreground">
                      {t('since', {
                        date: format.dateTime(new Date(`${terms.validFrom}T12:00:00Z`), {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                          timeZone: 'UTC',
                        }),
                      })}
                    </span>
                  )}
                </div>
                {manager && (
                  <UsagePriceDialog
                    slug={project.slug}
                    product={project.name}
                    projectId={project.id}
                    products={projects.map((p) => ({ id: p.id, name: p.name }))}
                    providers={providers}
                    items={items}
                    price={{ ...usagePriceFormValue(price, today), name }}
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
