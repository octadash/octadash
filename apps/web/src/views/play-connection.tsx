import { listConnectionApps } from '@octadash/db'
import { googlePlay } from '@octadash/integrations'
import {
  ArrowLeftIcon,
  CircleCheckIcon,
  ClockIcon,
  SmartphoneIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { PlayConnectDialog, type PlayConnectLabels } from '@/components/play-connect-dialog'
import { SettingsHeader } from '@/components/settings-page'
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
import { type playConnection, playDetails } from '@/server/play'
import { canManage } from '@/server/session'
import { appState } from '@/server/stores'
import { listProjects } from '@/server/visible'

/** The labels and guide of Connect Google Play and Change, in the viewer's language. */
export async function playConnectProps(change = false) {
  const [t, tc, locale] = await Promise.all([
    getTranslations('play'),
    getTranslations('common'),
    getLocale(),
  ])
  const lang = locale === 'pt-BR' ? 'pt-BR' : 'en'
  const labels: PlayConnectLabels = {
    button: change ? t('change') : t('connect.button'),
    title: change ? t('changeTitle') : t('connect.title'),
    body: change ? t('changeBody') : t('connect.body'),
    guideTitle: t('connect.guideTitle'),
    guideOpen: t('connect.guideOpen'),
    file: t('connect.file'),
    fileHint: change ? t('changeFileHint') : t('connect.fileHint'),
    keyInfoLabel: t('connect.keyInfoLabel'),
    keyInfo: googlePlay.keyHelp[lang],
    bucket: t('connect.bucket'),
    bucketHint: t('connect.bucketHint'),
    packages: t('connect.packages'),
    packagesHint: t('connect.packagesHint'),
    name: t('connect.name'),
    nameHint: t('connect.nameHint'),
    submit: change ? t('changeSubmit') : t('connect.submit'),
    cancel: tc('cancel'),
  }
  return {
    labels,
    steps: googlePlay.keyGuide.steps.map((s) => s[lang]),
    guideUrl: googlePlay.keyGuide.url,
  }
}

/**
 * One Google Play account: its service account, bucket and state, every
 * Android app it sees and the product each belongs to. An app with a
 * product is read at the next read (its files are already in the bucket);
 * until the bucket has a file for it, the app says it waits for data.
 */
export async function PlayConnectionView({
  org,
  connection,
}: {
  org: { id: string; role: string }
  connection: NonNullable<Awaited<ReturnType<typeof playConnection>>>
}) {
  const { id } = connection
  const { db } = services()
  const details = playDetails(connection)
  const [t, tc, format, apps, products, change] = await Promise.all([
    getTranslations('play'),
    getTranslations('common'),
    getFormatter(),
    listConnectionApps(db, id),
    listProjects(db, org.id),
    playConnectProps(true),
  ])
  const manager = canManage(org.role)
  const slugOf = new Map(products.map((p) => [p.id, p.slug]))
  const options = products.map((p) => ({ slug: p.slug, name: p.name }))
  const live = apps.filter((a) => !a.goneAt)
  const gone = apps.filter((a) => a.goneAt)
  const now = new Date()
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
              <PlayConnectDialog
                {...change}
                connection={connection.id}
                bucket={details.bucket}
                packages={details.packages}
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
        <dt className="text-muted-foreground">{t('email')}</dt>
        <dd className="font-mono text-xs wrap-anywhere">{details.email}</dd>
        <dt className="text-muted-foreground">{t('bucket')}</dt>
        <dd className="font-mono text-xs wrap-anywhere">gs://{details.bucket}</dd>
        {details.packages.length > 0 && (
          <>
            <dt className="text-muted-foreground">{t('typed')}</dt>
            <dd className="font-mono text-xs wrap-anywhere">{details.packages.join(', ')}</dd>
          </>
        )}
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
        <dt className="text-muted-foreground">{t('vitals')}</dt>
        <dd>
          {connection.notice ? (
            <span className="inline-flex items-start gap-1.5">
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
              <span>
                <span className="font-medium">{t('vitalsOff')}</span>
                <span className="block wrap-anywhere text-xs text-muted-foreground">
                  {connection.notice}
                </span>
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <CircleCheckIcon aria-hidden className="size-4 text-ok" />
              {t('vitalsOn')}
            </span>
          )}
        </dd>
      </dl>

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
                          {a.name !== a.id && (
                            <span className="font-mono text-xs text-muted-foreground wrap-anywhere">
                              {a.id}
                            </span>
                          )}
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
                                {a.importedAt ? t('states.waitingRead') : t('states.waitingFirst')}
                              </span>
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-start gap-1.5">
                            <CircleCheckIcon
                              aria-hidden
                              className="mt-0.5 size-4 shrink-0 text-ok"
                            />
                            <span>
                              {t('states.reading', { day: day(a.dataThrough ?? '') })}
                              {a.requestError && (
                                <span className="block wrap-anywhere text-xs text-muted-foreground">
                                  {t('states.partly', { error: a.requestError })}
                                </span>
                              )}
                              {product && (
                                <Link
                                  href={`/p/${product.slug}/traffic/play`}
                                  className="block text-xs text-brand underline-offset-4 hover:underline"
                                >
                                  {t('states.open', { product: product.name })}
                                </Link>
                              )}
                            </span>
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
