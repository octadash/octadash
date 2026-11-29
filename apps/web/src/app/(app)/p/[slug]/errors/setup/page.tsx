import {
  getProjectBySlug,
  hasPageScript,
  lastError,
  listArtifactBundles,
  listSources,
  sentryDsn,
} from '@octadash/db'
import {
  ArrowLeftIcon,
  CheckIcon,
  CodeIcon,
  FileCode2Icon,
  PlusIcon,
  ShieldCheckIcon,
} from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getTranslations } from 'next-intl/server'
import { dismissAreaAction } from '@/actions/areas'
import { addErrorsToSourceAction } from '@/actions/error-sources'
import { CopyField } from '@/components/copy-field'
import { DeleteSourceMapDialog } from '@/components/delete-source-map-dialog'
import { ErrorSourceForm } from '@/components/error-source-form'
import { ErrorsInstall } from '@/components/errors-install'
import { InfoTip } from '@/components/info-tip'
import { RouteDialog, RouteSheet } from '@/components/route-overlay'
import { SourceMapsSetup } from '@/components/source-maps-setup'
import { SourceTag } from '@/components/source-tag'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { canFeed } from '@/lib/area-setup'
import { isErrorPlatform } from '@/lib/errors-setup'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('errorsSetup')
  return { title: t('title') }
}

/**
 * Set up Errors for one product, as closed in the Configure canvas: its
 * sources (one that already sends page views can start sending errors), a new
 * source, and for the chosen one its DSN, the code for each platform, a test
 * error and a live wait for the first error.
 */
export default async function ErrorsSetupPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ source?: string; add?: string; maps?: string }>
}) {
  const { slug } = await params
  const { source: chosen, add, maps } = await searchParams
  const { org } = await requireOrg()
  const { db, clickhouse, env } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) notFound()
  const manager = canManage(org.role)
  const [sources, uploads, t, tp, format] = await Promise.all([
    listSources(db, org.id, project.id),
    listArtifactBundles(db, org.id, project.id),
    getTranslations('errorsSetup'),
    getTranslations('platforms'),
    getFormatter(),
  ])
  const sending = sources.filter((s) => s.areas.includes('errors'))
  const last = new Map(
    await Promise.all(
      sending.map(
        async (s) =>
          [s.id, await lastError(clickhouse, org.id, project.id, s.id).catch(() => null)] as const,
      ),
    ),
  )
  // The code opens in a panel over the list, for the source in the address.
  const current = chosen ? sending.find((s) => s.id === chosen) : undefined
  const base = `/p/${project.slug}/errors/setup`
  const ingest = env.OCTADASH_INGEST_URL

  const status = (s: (typeof sources)[number]) => {
    if (s.areas.includes('errors')) {
      const seen = last.get(s.id)
      return seen
        ? t('status.receiving', { time: format.relativeTime(seen.at) })
        : t('status.waiting')
    }
    const areas = s.areas.filter((a) => t.has(`areaNames.${a}`))
    return areas.length > 0
      ? t('status.other', {
          areas: format.list(
            areas.map((a) => t(`areaNames.${a}`)),
            { type: 'conjunction' },
          ),
        })
      : t('status.nothing')
  }

  return (
    <>
      <nav aria-label={t('trail')} className="text-sm text-muted-foreground">
        <Link
          href={`/p/${project.slug}/errors`}
          className="text-brand underline underline-offset-4"
        >
          {t('errors')}
        </Link>{' '}
        / {project.name}
      </nav>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('intro')}</p>
        </div>
        {manager && (
          <Button asChild>
            <Link href={`/p/${project.slug}/errors/setup?add=1`}>
              <PlusIcon data-icon="inline-start" aria-hidden />
              {t('addSource')}
            </Link>
          </Button>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          {sources.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2 className="font-display text-lg font-semibold">{t('sources')}</h2>
                </CardTitle>
                {sending.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t('sourcesHint')}</p>
                )}
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col divide-y divide-border">
                  {sources.map((s) => {
                    return (
                      <li
                        key={s.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0"
                      >
                        <div className="flex min-w-48 flex-1 flex-col gap-0.5">
                          <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                            {s.name}
                            {s.platform && tp.has(s.platform) && (
                              <Badge variant="secondary">{tp(s.platform)}</Badge>
                            )}
                          </span>
                          <span className="text-xs text-muted-foreground">{status(s)}</span>
                        </div>
                        <div className="ml-auto">
                          {s.areas.includes('errors') ? (
                            <Button asChild size="sm" variant="outline">
                              <Link href={`${base}?source=${s.id}`} scroll={false}>
                                <CodeIcon data-icon="inline-start" aria-hidden />
                                {t('show')}
                              </Link>
                            </Button>
                          ) : (
                            manager && (
                              <form action={addErrorsToSourceAction}>
                                <input type="hidden" name="slug" value={project.slug} />
                                <input type="hidden" name="source" value={s.id} />
                                <Button type="submit" size="sm" variant="outline">
                                  {t('useForErrors')}
                                </Button>
                              </form>
                            )
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </CardContent>
            </Card>
          )}

          {sources.length === 0 && (
            <Card>
              <CardContent className="flex flex-col items-start gap-3">
                <p className="text-sm text-muted-foreground">
                  {manager ? t('empty') : t('noSource')}
                </p>
                {manager && (
                  <Button asChild>
                    <Link href={`${base}?add=1`} scroll={false}>
                      <PlusIcon data-icon="inline-start" aria-hidden />
                      {t('addSource')}
                    </Link>
                  </Button>
                )}
              </CardContent>
            </Card>
          )}

          {sending.length > 0 && (
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div className="flex max-w-xl flex-col gap-1">
                  <CardTitle>
                    <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
                      {t('sourceMaps.title')}
                      <InfoTip label={t('sourceMaps.infoLabel')} title={t('sourceMaps.title')}>
                        {t('sourceMaps.info')}
                      </InfoTip>
                    </h2>
                  </CardTitle>
                  <p className="text-sm text-muted-foreground">{t('sourceMaps.intro')}</p>
                </div>
                <Button asChild size="sm" variant="outline">
                  <Link href={`${base}?maps=1`} scroll={false}>
                    <FileCode2Icon data-icon="inline-start" aria-hidden />
                    {t('sourceMaps.setUp')}
                  </Link>
                </Button>
              </CardHeader>
              <CardContent>
                {uploads.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('sourceMaps.empty')}</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-border">
                    {uploads.map((u) => (
                      <li
                        key={u.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0"
                      >
                        <div className="flex min-w-48 flex-1 flex-col gap-0.5">
                          {u.release ? (
                            <span className="font-mono text-sm font-medium break-all">
                              {u.release}
                              {u.dist ? ` (${u.dist})` : ''}
                            </span>
                          ) : (
                            <span className="text-sm font-medium">{t('sourceMaps.noRelease')}</span>
                          )}
                          <span className="text-xs text-muted-foreground">
                            {t('sourceMaps.meta', {
                              maps: u.maps,
                              files: u.files,
                              size: format.number(u.bytes / 1_000_000, {
                                maximumFractionDigits: 1,
                              }),
                              when: format.relativeTime(u.createdAt),
                            })}
                            {' · '}
                            {u.lastUsedAt
                              ? t('sourceMaps.used', { when: format.relativeTime(u.lastUsedAt) })
                              : t('sourceMaps.notUsed')}
                            {u.projectIds.length === 0 && ` · ${t('sourceMaps.everyProduct')}`}
                          </span>
                        </div>
                        {manager && (
                          <DeleteSourceMapDialog
                            id={u.id}
                            slug={project.slug}
                            labels={{
                              trigger: t('sourceMaps.delete', {
                                release: u.release ?? t('sourceMaps.noRelease'),
                              }),
                              title: t('sourceMaps.deleteTitle'),
                              body: t('sourceMaps.deleteBody'),
                              cancel: t('sourceMaps.cancel'),
                              confirm: t('sourceMaps.deleteConfirm'),
                            }}
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          )}

          {maps === '1' && (
            <RouteSheet
              closeHref={base}
              title={t('sourceMaps.title')}
              description={t('sourceMaps.sheetHint')}
              closeLabel={t('close')}
            >
              <SourceMapsSetup slug={project.slug} ingestUrl={ingest} canCreate={manager} />
            </RouteSheet>
          )}

          {manager && (add === '1' || add === 'server') && (
            <RouteDialog closeHref={base} title={t('addSource')} description={t('addSourceHint')}>
              <ErrorSourceForm
                slug={project.slug}
                runtime={add === 'server' ? 'server' : 'browser'}
              />
            </RouteDialog>
          )}

          {current?.public_key && (
            <RouteSheet
              closeHref={base}
              title={current.name}
              description={t('codeHint')}
              closeLabel={t('close')}
            >
              <SourceTag
                name={current.name}
                platform={
                  current.platform && tp.has(current.platform) ? tp(current.platform) : undefined
                }
                publicKey={current.public_key}
              />
              <div className="flex flex-col gap-1.5">
                <span className="flex items-center gap-1 text-sm font-medium">
                  {t('dsn')}
                  <InfoTip label={t('dsnInfoLabel')} title={t('dsn')}>
                    {t('dsnInfo')}
                  </InfoTip>
                </span>
                <CopyField
                  value={sentryDsn(ingest, current.public_key, String(project.ingest_id))}
                  label={t('dsn')}
                  copyLabel={t('copy')}
                  copiedLabel={t('copied')}
                />
                <span className="text-xs text-muted-foreground">{t('dsnHint')}</span>
              </div>
              <ErrorsInstall
                key={current.id}
                sourceId={current.id}
                ingestUrl={ingest}
                browserUrl={project.browser_address}
                publicKey={current.public_key}
                dsn={sentryDsn(ingest, current.public_key, String(project.ingest_id))}
                platform={
                  current.platform && isErrorPlatform(current.platform) ? current.platform : 'other'
                }
                issueHref={`/p/${project.slug}/errors`}
                errorsHref={`/p/${project.slug}/errors`}
                scriptOn={hasPageScript(current.platform ?? '', current.areas)}
                sourceName={current.name}
                addServerHref={
                  canFeed('logs', current.platform ?? '')
                    ? undefined
                    : `/p/${project.slug}/errors/setup?add=server`
                }
              />
            </RouteSheet>
          )}

          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href={`/p/${project.slug}`}>
                <ArrowLeftIcon data-icon="inline-start" aria-hidden />
                {t('back', { name: project.name })}
              </Link>
            </Button>
            {manager && sending.length === 0 && (
              <form action={dismissAreaAction}>
                <input type="hidden" name="slug" value={project.slug} />
                <input type="hidden" name="area" value="errors" />
                <Button type="submit" variant="ghost" className="text-muted-foreground">
                  {t('wontUse')}
                </Button>
              </form>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle>
                <h2 className="text-sm font-semibold">{t('example')}</h2>
              </CardTitle>
              <Badge variant="outline">{t('exampleBadge')}</Badge>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <ul className="flex flex-col gap-3">
                {(t.raw('exampleIssues') as { title: string; meta: string }[]).map((e) => (
                  <li key={e.title} className="flex flex-col gap-0.5">
                    <span className="font-mono text-xs font-medium break-words">{e.title}</span>
                    <span className="text-xs text-muted-foreground">{e.meta}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">{t('exampleNote')}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <ShieldCheckIcon aria-hidden className="size-4 text-ok" />
                  {t('private')}
                </h2>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="flex flex-col gap-2 text-sm text-muted-foreground">
                {(t.raw('privateItems') as string[]).map((item) => (
                  <li key={item} className="flex gap-2">
                    <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
                    {item}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  )
}
