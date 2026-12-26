import { appsInSales, listConnectionApps, listStoreVendors } from '@octadash/db'
import {
  ArrowLeftIcon,
  CircleCheckIcon,
  ClockIcon,
  LoaderCircleIcon,
  SmartphoneIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { SettingsHeader } from '@/components/settings-page'
import { StoreConnectDialog } from '@/components/store-connect-dialog'
import { RemoveStoreDialog, StoreAppProductSelect } from '@/components/store-forms'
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
import { canManage } from '@/server/session'
import { appState, type storeConnection, storeIssuer } from '@/server/stores'
import { listProjects } from '@/server/visible'
import { storeConnectProps } from './store-connections'
import { StoreSales } from './store-sales'

/**
 * One App Store Connect account: its key and state, every app it lists and
 * the product each belongs to. Picking a product asks Apple for the app's
 * reports; until the first ones exist (1 to 2 days) the app says it waits.
 */
export async function StoreConnectionView({
  org,
  connection,
}: {
  org: { id: string; role: string }
  connection: NonNullable<Awaited<ReturnType<typeof storeConnection>>>
}) {
  const { id } = connection
  const { db, clickhouse } = services()
  const [t, tc, format, apps, products, change, vendors, selling] = await Promise.all([
    getTranslations('stores'),
    getTranslations('common'),
    getFormatter(),
    listConnectionApps(db, id),
    listProjects(db, org.id),
    storeConnectProps(true),
    listStoreVendors(db, id),
    appsInSales(clickhouse, org.id, id).catch(() => null),
  ])
  const manager = canManage(org.role)
  const slugOf = new Map(products.map((p) => [p.id, p.slug]))
  const options = products.map((p) => ({ slug: p.slug, name: p.name }))
  const live = apps.filter((a) => !a.goneAt)
  const gone = apps.filter((a) => a.goneAt)
  const now = new Date()
  const read = vendors.length > 0 && vendors.every((v) => v.readAt && !v.error)
  /** What a person should know about an app's sales, if anything. */
  const salesNote = (a: (typeof apps)[number]) =>
    !a.projectId
      ? null
      : read && selling && selling.size > 0 && !selling.has(a.id)
        ? t('sales.missing')
        : a.iapBy === 'revenuecat'
          ? t('sales.revenuecat')
          : a.iapBy === 'unknown' && a.projectId && vendors.length > 0 && read
            ? t('sales.unknown')
            : null
  const day = (value: string) =>
    format.dateTime(new Date(`${value}T12:00:00Z`), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <Link
        href="/settings/integrations"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        {t('back')}
      </Link>
      <SettingsHeader
        title={connection.name}
        intro={
          <span className="inline-flex flex-wrap items-center gap-1">
            {t('pageIntro')}
            <InfoTip label={t('infoLabel')} title={t('pageTitle')}>
              {t('pageInfo')}
            </InfoTip>
          </span>
        }
        action={
          manager ? (
            <div className="flex flex-wrap gap-2">
              <StoreConnectDialog
                {...change}
                connection={connection.id}
                issuer={storeIssuer(connection)}
                variant="outline"
              />
              <RemoveStoreDialog
                connection={connection.id}
                labels={{
                  trigger: t('remove'),
                  title: t('removeTitle', { name: connection.name }),
                  body: t('removeBody'),
                  cancel: tc('cancel'),
                  confirm: t('removeConfirm'),
                }}
              />
            </div>
          ) : null
        }
      />
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">{t('issuer')}</dt>
        <dd className="font-mono text-xs wrap-anywhere">{storeIssuer(connection)}</dd>
        <dt className="text-muted-foreground">{t('keyId')}</dt>
        <dd className="font-mono text-xs">{connection.key_hint}</dd>
        <dt className="text-muted-foreground">{t('state')}</dt>
        <dd>
          {connection.status === 'failing' ? (
            <span className="inline-flex items-start gap-1.5">
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-error" />
              <span>
                <span className="font-medium text-error">{t('failing')}</span>
                {connection.last_error && (
                  <span className="block wrap-anywhere text-xs text-muted-foreground">
                    {connection.last_error}
                  </span>
                )}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <CircleCheckIcon aria-hidden className="size-4 text-ok" />
              {connection.synced_at
                ? t('read', { time: format.relativeTime(connection.synced_at, now) })
                : t('importing')}
            </span>
          )}
        </dd>
      </dl>

      <StoreSales connection={connection.id} vendors={vendors} manager={manager} />

      {live.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SmartphoneIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">{t('productsHint')}</p>
          <div className="rounded-xl border border-border bg-card">
            <Table scrollLabel={t('appsTitle')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.app')}</TableHead>
                  <TableHead>{t('columns.state')}</TableHead>
                  <TableHead>{t('columns.product')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {live.map((a) => {
                  const state = appState(a)
                  const product = products.find((p) => p.id === a.projectId)
                  return (
                    <TableRow key={a.id}>
                      <TableCell className="align-top">
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium">{a.name}</span>
                          <span className="font-mono text-xs text-muted-foreground wrap-anywhere">
                            {[a.bundleId, a.id].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="max-w-80 align-top text-sm whitespace-normal">
                        {state === 'noProduct' ? (
                          <span className="text-muted-foreground">{t('states.noProduct')}</span>
                        ) : state === 'failing' ? (
                          <span className="inline-flex items-start gap-1.5">
                            <TriangleAlertIcon
                              aria-hidden
                              className="mt-0.5 size-4 shrink-0 text-error"
                            />
                            <span>
                              <span className="font-medium text-error">{t('states.failing')}</span>
                              <span className="block wrap-anywhere text-xs text-muted-foreground">
                                {a.requestError}
                              </span>
                            </span>
                          </span>
                        ) : state === 'waiting' ? (
                          <span className="inline-flex items-start gap-1.5">
                            <ClockIcon
                              aria-hidden
                              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                            />
                            <span>
                              <span className="font-medium">{t('states.waiting')}</span>
                              <span className="block text-xs text-muted-foreground">
                                {a.requestedAt
                                  ? t('states.waitingSince', {
                                      time: format.relativeTime(a.requestedAt, now),
                                    })
                                  : t('states.waitingFirst')}
                              </span>
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-start gap-1.5">
                            {a.importedAt ? (
                              <CircleCheckIcon
                                aria-hidden
                                className="mt-0.5 size-4 shrink-0 text-ok"
                              />
                            ) : (
                              <LoaderCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                            )}
                            <span>
                              {t('states.reading', { day: day(a.dataThrough ?? '') })}
                              {product && (
                                <Link
                                  href={`/p/${product.slug}/traffic/store`}
                                  className="block text-xs text-brand underline-offset-4 hover:underline"
                                >
                                  {t('states.open', { product: product.name })}
                                </Link>
                              )}
                            </span>
                          </span>
                        )}
                        {salesNote(a) && (
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {salesNote(a)}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="align-top">
                        {manager ? (
                          <StoreAppProductSelect
                            connection={connection.id}
                            app={a.id}
                            current={a.projectId ? (slugOf.get(a.projectId) ?? '') : ''}
                            products={options}
                            label={t('productLabel', { name: a.name })}
                            none={t('noProduct')}
                            saved={t('saved')}
                          />
                        ) : (
                          <span className="text-sm">{product?.name ?? t('noProduct')}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          {gone.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {t('gone', { count: gone.length, names: gone.map((a) => a.name).join(', ') })}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
