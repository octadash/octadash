import { listConnectionProjects, listConnections, listCostShares, listProjects } from '@octadash/db'
import { costProvider, moneyGateway } from '@octadash/integrations'
import { CircleCheckIcon, LoaderCircleIcon, PlugIcon, TriangleAlertIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { type AccountArea, ConnectAccountDialog } from '@/components/connect-account-dialog'
import { InfoTip } from '@/components/info-tip'
import { SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.integrationsPage')
  return { title: t('title') }
}

/**
 * Settings › Integrations: every account the organization connected (cost
 * providers, fixed bills, payment gateways), with the products each serves.
 * An account is the organization's; each product marks its own part on its
 * own screen, so the products here link there.
 */
export default async function IntegrationsPage() {
  const { org } = await requireOrg()
  const { db } = services()
  const [t, format, connections, shares, moneyProjects, products] = await Promise.all([
    getTranslations('settings.integrationsPage'),
    getFormatter(),
    listConnections(db, org.id),
    listCostShares(db, org.id),
    listConnectionProjects(db, org.id),
    listProjects(db, org.id),
  ])
  const productOf = new Map(products.map((p) => [p.id, p]))
  const now = new Date()
  const rows = connections.flatMap((c) => {
    const gateway = moneyGateway(c.integration)
    const provider = costProvider(c.integration)
    const area: AccountArea | null = gateway
      ? 'money'
      : provider || c.integration === 'fixed'
        ? 'costs'
        : null
    if (!area) return []
    const served = (
      area === 'money'
        ? moneyProjects.filter((m) => m.connectionId === c.id)
        : shares.filter((s) => s.connectionId === c.id)
    )
      .map((s) => productOf.get(s.projectId))
      .filter((p) => p !== undefined)
    return [
      {
        id: c.id,
        name: c.name,
        kind: gateway?.name ?? provider?.name ?? t('fixed'),
        area,
        read: c.integration !== 'fixed',
        status: c.status,
        error: c.last_error,
        synced: c.synced_at,
        keyHint: c.key_hint,
        served,
      },
    ]
  })
  const manager = canManage(org.role)
  const dialog = manager ? (
    <ConnectAccountDialog
      products={products.map((p) => ({ slug: p.slug, name: p.name }))}
      labels={{
        button: t('connect.button'),
        title: t('connect.title'),
        body: t('connect.body'),
        area: t('connect.area'),
        areas: { costs: t('areas.costs'), money: t('areas.money') },
        areaHints: { costs: t('connect.costsHint'), money: t('connect.moneyHint') },
        product: t('connect.product'),
        productHint: t('connect.productHint'),
        go: t('connect.go'),
      }}
    />
  ) : null

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <SettingsHeader
        title={t('title')}
        intro={
          <span className="inline-flex flex-wrap items-center gap-1">
            {t('intro')}
            <InfoTip label={t('infoLabel')} title={t('title')}>
              {t('info')}
            </InfoTip>
          </span>
        }
        action={dialog}
      />
      {rows.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PlugIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
          {dialog}
        </Empty>
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.account')}</TableHead>
                <TableHead>{t('columns.area')}</TableHead>
                <TableHead>{t('columns.state')}</TableHead>
                <TableHead>{t('columns.products')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-2 font-medium">
                        {r.name}
                        {r.name !== r.kind && <Badge variant="secondary">{r.kind}</Badge>}
                      </span>
                      {r.read && r.keyHint && (
                        <span className="font-mono text-xs text-muted-foreground">
                          {t('key', { hint: r.keyHint })}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>{t(`areas.${r.area}`)}</TableCell>
                  <TableCell className="text-sm">
                    {!r.read ? (
                      <span className="text-muted-foreground">{t('state.bill')}</span>
                    ) : r.status === 'failing' ? (
                      <span className="inline-flex items-start gap-1.5">
                        <TriangleAlertIcon
                          aria-hidden
                          className="mt-0.5 size-4 shrink-0 text-error"
                        />
                        <span>
                          <span className="font-medium text-error">{t('state.failing')}</span>
                          {r.error && (
                            <span className="block max-w-64 wrap-anywhere text-xs text-muted-foreground">
                              {r.error}
                            </span>
                          )}
                        </span>
                      </span>
                    ) : r.status === 'importing' ? (
                      <span className="inline-flex items-center gap-1.5">
                        <LoaderCircleIcon aria-hidden className="size-4 text-muted-foreground" />
                        {t('state.importing')}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5">
                        <CircleCheckIcon aria-hidden className="size-4 text-ok" />
                        {r.synced
                          ? t('state.ok', { time: format.relativeTime(r.synced, now) })
                          : t('state.waiting')}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {r.served.length === 0 ? (
                      <span className="text-sm text-muted-foreground">{t('noProducts')}</span>
                    ) : (
                      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                        {r.served.map((p) => (
                          <li key={p.id}>
                            <Link
                              href={`/p/${p.slug}/${r.area}/setup`}
                              className="text-brand underline-offset-4 hover:underline"
                              aria-label={t('partLabel', { product: p.name, account: r.name })}
                            >
                              {p.name}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="text-sm text-muted-foreground">{t('howParts')}</p>
    </div>
  )
}
