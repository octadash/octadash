import { APP_STORE_GATEWAY, listConnectionProjects, listConnections } from '@octadash/db'
import { moneyGateway } from '@octadash/integrations'
import { TriangleAlertIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { accountLabel } from '@/server/accounts'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

/**
 * "Where Lumen's revenue comes from": each payment account this product
 * reads, the rule that picks its payments, who else the account serves, and
 * the way to change it here or on the account's page in Integrations.
 */
export async function MoneySources({
  orgId,
  product,
}: {
  orgId: string
  product: { id: string; name: string; slug: string }
}) {
  const { db } = services()
  const manager = canManage((await requireOrg()).org.role)
  const [connections, links, projects, t, ta, format] = await Promise.all([
    listConnections(db, orgId),
    listConnectionProjects(db, orgId),
    listProjects(db, orgId),
    getTranslations('moneyArea.sources'),
    getTranslations('accounts.money'),
    getFormatter(),
  ])
  const names = new Map(projects.map((p) => [p.id, p.name]))
  const rows = connections.flatMap((c) => {
    if (!moneyGateway(c.integration) && c.integration !== APP_STORE_GATEWAY) return []
    const mine = links.find((l) => l.connectionId === c.id && l.projectId === product.id)
    if (!mine) return []
    const others = links
      .filter((l) => l.connectionId === c.id && l.projectId !== product.id)
      .map((l) => names.get(l.projectId) ?? '')
    return [{ connection: c, rule: mine.rule, others }]
  })
  if (rows.length === 0) return null
  const setup = `/p/${product.slug}/money/setup`

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="inline-flex flex-wrap items-center gap-1 font-semibold">
            {t('title', { product: product.name })}
            <InfoTip label={t('infoLabel')} title={t('title', { product: product.name })}>
              {t('info')}
            </InfoTip>
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ul className="flex flex-col divide-y divide-border">
          {rows.map(({ connection: c, rule, others }) => {
            const values = rule.mode === 'all' ? [] : rule.values
            const store = c.integration === APP_STORE_GATEWAY
            return (
              <li
                key={c.id}
                className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 py-3 text-sm"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Link
                    href={`/settings/integrations/${c.id}`}
                    className="font-medium text-brand underline-offset-4 hover:underline"
                  >
                    {accountLabel(c)}
                  </Link>
                  <span className="text-muted-foreground">
                    {store
                      ? t('appStore', { count: values.length })
                      : ta(`rule.${rule.mode}`, { count: values.length })}
                    {!store && values.length > 0 && values.length <= 3 && (
                      <>
                        {': '}
                        <span className="font-mono text-xs">
                          {format.list(values, { type: 'conjunction' })}
                        </span>
                      </>
                    )}
                  </span>
                  {others.length > 0 && (
                    <span className="text-xs text-muted-foreground">
                      {t('alsoServes', {
                        products: format.list(others, { type: 'conjunction' }),
                      })}
                    </span>
                  )}
                </div>
                <div className="flex flex-col items-end gap-1">
                  {c.status === 'failing' ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-error">
                      <TriangleAlertIcon aria-hidden className="size-4" />
                      {t('failing')}
                    </span>
                  ) : c.status === 'importing' ? (
                    <span className="text-muted-foreground">{t('importing')}</span>
                  ) : null}
                  {manager && (
                    <Link
                      href={store ? `/settings/integrations/${c.id}` : setup}
                      className="text-brand underline underline-offset-4"
                    >
                      {t('change')}
                    </Link>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
        {manager && (
          <Button asChild variant="outline" size="sm" className="self-start">
            <Link href={setup}>{t('add')}</Link>
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
