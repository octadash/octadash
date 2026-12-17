import { listExportDestinations } from '@octadash/db'
import { DatabaseIcon, PlusIcon, WebhookIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { DataExportForm } from '@/components/data-export-form'
import { ExportDestinationActions, ExportDestinationDialog } from '@/components/export-destinations'
import { InfoTip } from '@/components/info-tip'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { EXPORT_KIND_NAMES } from '@/lib/export-kinds'
import { exportOpens } from '@/server/api-http'
import { services } from '@/server/context'
import { backfillState, destinationState, destinationTarget } from '@/server/export-destinations'
import { canManage, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

const day = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Settings › Data export: every member downloads the raw rows Octadash keeps
 * (events, errors, logs, uptime checks, AI calls, payments...) as CSV or
 * NDJSON. Owners and admins also send them on their own, as they arrive, to a
 * webhook or an S3-compatible bucket (continuous export). The same download,
 * and every tool of the MCP server, are in the REST API for scripts and other
 * tools.
 */
export default async function DataExportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const [{ org, access, areas }, t, td, tk, format, query] = await Promise.all([
    requireOrg(),
    getTranslations('dataExport'),
    getTranslations('exportDestinations'),
    getTranslations('dataExport.kinds'),
    getFormatter(),
    searchParams,
  ])
  // Continuous export sends every product's data: only for managers who see the whole organization.
  const manager = canManage(org.role) && access === null
  const [products, destinations] = await Promise.all([
    listProjects(services().db, org.id),
    manager ? listExportDestinations(services().db, org.id) : Promise.resolve([]),
  ])
  const productList = products.map((p) => ({ slug: p.slug, name: p.name }))
  const slugOf = (id: string) => products.find((p) => p.id === id)?.slug
  const now = new Date()
  const isDay = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined)
  const kinds = EXPORT_KIND_NAMES.filter((k) => exportOpens(areas, k))
  const kind = (kinds as readonly string[]).includes(query.kind ?? '')
    ? (query.kind as (typeof EXPORT_KIND_NAMES)[number])
    : (kinds[0] ?? 'events')
  const product = products.some((p) => p.slug === query.product) ? (query.product ?? '') : ''

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader title={t('title')} intro={t('intro')} />
      <SettingsCard title={t('downloadTitle')}>
        <DataExportForm
          products={products.map((p) => ({ slug: p.slug, name: p.name }))}
          kinds={kinds}
          initial={{
            kind,
            product,
            from: isDay(query.from) ?? day(new Date(now.getTime() - 6 * 86_400_000)),
            to: isDay(query.to) ?? day(now),
            format: query.format === 'ndjson' ? 'ndjson' : 'csv',
          }}
        />
      </SettingsCard>
      {manager && (
        <SettingsCard
          title={td('title')}
          info={
            <InfoTip label={td('about', { label: td('title') })} title={td('title')}>
              {td('info')}
            </InfoTip>
          }
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="max-w-xl text-sm text-muted-foreground">{td('intro')}</p>
            <ExportDestinationDialog
              products={productList}
              values={{
                name: '',
                type: 'webhook',
                kinds: ['events'],
                products: [],
                format: 'ndjson',
                everyMinutes: 5,
                config: {},
                savedSecrets: [],
              }}
              trigger={
                <Button>
                  <PlusIcon />
                  {td('new')}
                </Button>
              }
            />
          </div>
          {destinations.length === 0 ? (
            <Empty className="border border-dashed border-border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <WebhookIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <h3>{td('emptyTitle')}</h3>
                </EmptyTitle>
                <EmptyDescription>{td('emptyBody')}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {destinations.map((destination) => {
                const state = destinationState(destination)
                const past = backfillState(destination)
                const now = Date.now()
                return (
                  <li key={destination.id} className="flex flex-col gap-2 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {destination.type === 'webhook' ? (
                        <WebhookIcon className="size-4 text-muted-foreground" aria-hidden />
                      ) : (
                        <DatabaseIcon className="size-4 text-muted-foreground" aria-hidden />
                      )}
                      <div className="flex min-w-48 flex-1 flex-col gap-0.5">
                        <span className="text-sm font-medium">{destination.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {td(`types.${destination.type}`)} · {destinationTarget(destination)} ·{' '}
                          {td('everyShort', {
                            interval: td(`intervals.${destination.everyMinutes as 5 | 60 | 1440}`),
                          })}
                        </span>
                      </div>
                      <ExportDestinationDialog
                        products={productList}
                        values={{
                          id: destination.id,
                          name: destination.name,
                          type: destination.type,
                          kinds: destination.kinds,
                          products: (destination.projectIds ?? []).flatMap(
                            (id) => slugOf(id) ?? [],
                          ),
                          format: destination.format,
                          everyMinutes: destination.everyMinutes,
                          config: Object.fromEntries(
                            Object.entries(destination.config).map(([k, v]) => [k, String(v)]),
                          ),
                          savedSecrets: destination.savedSecrets,
                        }}
                        trigger={
                          <Button variant="outline" size="sm">
                            {td('edit')}
                          </Button>
                        }
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {destination.kinds.map((kind) => tk(kind)).join(', ')} ·{' '}
                      {destination.projectIds
                        ? destination.projectIds.flatMap((id) => slugOf(id) ?? []).join(', ')
                        : td('allProducts')}
                    </p>
                    <p className="flex items-start gap-1.5 text-xs" role="status">
                      <StatusDot
                        className="mt-1"
                        status={
                          state === 'failing'
                            ? 'down'
                            : state === 'paused'
                              ? 'paused'
                              : state === 'waiting'
                                ? 'unknown'
                                : 'up'
                        }
                      />
                      <span
                        className={state === 'failing' ? 'text-error' : 'text-muted-foreground'}
                      >
                        {state === 'failing'
                          ? td('failing', {
                              since: format.relativeTime(destination.failingSince ?? now, now),
                              error: destination.lastError ?? '',
                            })
                          : state === 'paused'
                            ? td('paused')
                            : state === 'waiting'
                              ? td('waiting')
                              : td('sending', {
                                  rows: destination.rowsSent,
                                  when: destination.lastSentAt
                                    ? format.relativeTime(destination.lastSentAt, now)
                                    : td('never'),
                                })}
                      </span>
                    </p>
                    {past && (
                      <p className="flex items-start gap-1.5 text-xs" role="status">
                        <StatusDot
                          className="mt-1"
                          status={
                            past.state === 'failing'
                              ? 'down'
                              : past.state === 'done'
                                ? 'up'
                                : 'unknown'
                          }
                        />
                        <span
                          className={
                            past.state === 'failing' ? 'text-error' : 'text-muted-foreground'
                          }
                        >
                          {td(`backfill.${past.state}`, {
                            from: format.dateTime(new Date(`${past.from}T12:00:00Z`), {
                              dateStyle: 'medium',
                              timeZone: 'UTC',
                            }),
                            rows: past.rowsSent,
                            error: past.error ?? '',
                          })}
                        </span>
                      </p>
                    )}
                    <ExportDestinationActions
                      id={destination.id}
                      name={destination.name}
                      enabled={destination.enabled}
                      backfilling={past?.state === 'sending' || past?.state === 'failing'}
                    />
                  </li>
                )
              })}
            </ul>
          )}
        </SettingsCard>
      )}
      <SettingsCard title={t('apiTitle')}>
        <p className="text-sm text-muted-foreground">
          {t.rich('apiText', {
            tokens: (chunks) => (
              <Link href="/settings/api-tokens" className="text-brand underline underline-offset-4">
                {chunks}
              </Link>
            ),
          })}
        </p>
        <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs">
          <code>{`curl -H "Authorization: Bearer oct_..." \\
  "${services().env.OCTADASH_URL.replace(/\/+$/, '')}/api/v1/export/events?from=${day(new Date(now.getTime() - 6 * 86_400_000))}&to=${day(now)}"`}</code>
        </pre>
        <p className="text-sm text-muted-foreground">
          {t.rich('apiDocs', {
            docs: (chunks) => (
              <a
                href="https://docs.octadash.com/use/api"
                className="text-brand underline underline-offset-4"
              >
                {chunks}
              </a>
            ),
          })}
        </p>
      </SettingsCard>
    </div>
  )
}
