import { listConnectionResources, listProjects } from '@octadash/db'
import { infraPlatform } from '@octadash/integrations'
import {
  ArrowLeftIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  LoaderCircleIcon,
  ServerIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { InfraConnectDialog } from '@/components/infra-connect-dialog'
import { InfraProductSelect, RemoveInfraDialog } from '@/components/infra-forms'
import { SettingsHeader } from '@/components/settings-page'
import { StatusDot } from '@/components/status-dot'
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
import { infraLook, infraWord } from '@/lib/infra'
import { services } from '@/server/context'
import { byGroup, infraConnection, infraUrl } from '@/server/infra'
import { canManage, requireOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('infra')
  return { title: t('pageTitle') }
}

/**
 * One platform connection (Coolify): what it runs, grouped as the platform
 * groups it, and the product each resource belongs to. Nothing opens an
 * emergency until a resource has a product.
 */
export default async function InfraConnectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { org } = await requireOrg()
  const connection = await infraConnection(org.id, id)
  if (!connection) notFound()
  const platform = infraPlatform(connection.integration)
  const { db } = services()
  const [t, tc, format, locale, resources, products] = await Promise.all([
    getTranslations('infra'),
    getTranslations('common'),
    getFormatter(),
    getLocale(),
    listConnectionResources(db, id),
    listProjects(db, org.id),
  ])
  const manager = canManage(org.role)
  const url = infraUrl(connection)
  const slugOf = new Map(products.map((p) => [p.id, p.slug]))
  const options = products.map((p) => ({ slug: p.slug, name: p.name }))
  const live = resources.filter((r) => !r.goneAt)
  const gone = resources.filter((r) => r.goneAt)
  const groups = byGroup(live)
  const now = new Date()
  const connectLabels = {
    button: t('changeKey'),
    title: t('changeKeyTitle'),
    body: t('changeKeyBody'),
    url: t('connect.url'),
    urlHint: t('connect.urlHint'),
    name: t('connect.name'),
    nameHint: t('connect.nameHint'),
    key: t('connect.key'),
    keyInfoLabel: t('connect.keyInfoLabel'),
    keyInfo: platform?.keyHelp[locale === 'pt-BR' ? 'pt-BR' : 'en'] ?? '',
    submit: t('changeKeySubmit'),
    cancel: tc('cancel'),
  }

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
            {t('pageIntro', { platform: platform?.name ?? '' })}
            <InfoTip label={t('infoLabel')} title={t('pageTitle')}>
              {t('pageInfo')}
            </InfoTip>
          </span>
        }
        action={
          manager ? (
            <div className="flex flex-wrap gap-2">
              <InfraConnectDialog
                labels={connectLabels}
                connection={connection.id}
                url={url}
                variant="outline"
              />
              <RemoveInfraDialog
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
        <dt className="text-muted-foreground">{t('address')}</dt>
        <dd className="wrap-anywhere">
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-brand underline-offset-4 hover:underline"
            >
              {url}
              <ExternalLinkIcon aria-hidden className="size-3.5" />
            </a>
          ) : null}
        </dd>
        <dt className="text-muted-foreground">{t('token')}</dt>
        <dd className="font-mono text-xs">{t('tokenHint', { hint: connection.key_hint })}</dd>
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
          ) : connection.status === 'importing' ? (
            <span className="inline-flex items-center gap-1.5">
              <LoaderCircleIcon aria-hidden className="size-4 text-muted-foreground" />
              {t('importing')}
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

      {live.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ServerIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-6">
          <p className="text-sm text-muted-foreground">{t('productsHint')}</p>
          {groups.map(({ group, items }) => {
            const slugs = new Set(items.map((r) => (r.projectId ? slugOf.get(r.projectId) : '')))
            const common = slugs.size === 1 ? ([...slugs][0] ?? '') : null
            const title = group || t('noGroup')
            return (
              <section key={group} className="flex flex-col gap-2" aria-label={title}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-medium">{title}</h2>
                  {manager && items.length > 1 && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span aria-hidden>{t('allOf')}</span>
                      <InfraProductSelect
                        connection={connection.id}
                        resources={items.map((r) => r.id)}
                        current={common}
                        products={options}
                        label={t('groupProductLabel', { group: title })}
                        none={t('noProduct')}
                        mixed={t('mixed')}
                        saved={t('saved')}
                      />
                    </div>
                  )}
                </div>
                <div className="overflow-x-auto rounded-xl border border-border bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('columns.name')}</TableHead>
                        <TableHead>{t('columns.state')}</TableHead>
                        <TableHead className="text-right">{t('columns.restarts')}</TableHead>
                        <TableHead>{t('columns.product')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((r) => {
                        const slug = r.projectId ? (slugOf.get(r.projectId) ?? '') : ''
                        const product = products.find((p) => p.id === r.projectId)
                        return (
                          <TableRow key={r.id}>
                            <TableCell>
                              <div className="flex flex-col gap-0.5">
                                <span className="flex flex-wrap items-center gap-2 font-medium">
                                  {r.link ? (
                                    <a
                                      href={r.link}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="underline-offset-4 hover:underline"
                                    >
                                      {r.name}
                                    </a>
                                  ) : (
                                    r.name
                                  )}
                                  <Badge variant="secondary">{t(`kinds.${r.kind}`)}</Badge>
                                </span>
                                {r.url && (
                                  <span className="wrap-anywhere text-xs text-muted-foreground">
                                    {r.url}
                                  </span>
                                )}
                              </div>
                            </TableCell>
                            <TableCell className="text-sm">
                              <span className="inline-flex items-center gap-1.5">
                                <StatusDot status={infraLook(r)} />
                                {t(`states.${infraWord(r)}`)}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {t('since', { time: format.relativeTime(r.stateSince, now) })}
                              </span>
                            </TableCell>
                            <TableCell className="text-right text-sm tabular-nums">
                              {r.restarts}
                              {r.gaveUp && (
                                <span className="block text-xs text-error">{t('gaveUp')}</span>
                              )}
                            </TableCell>
                            <TableCell>
                              {manager ? (
                                <InfraProductSelect
                                  connection={connection.id}
                                  resources={[r.id]}
                                  current={slug}
                                  products={options}
                                  label={t('productLabel', { name: r.name })}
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
              </section>
            )
          })}
          {gone.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {t('gone', { count: gone.length, names: gone.map((r) => r.name).join(', ') })}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
