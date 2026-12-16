import { BellRingIcon, EyeOffIcon, FilterIcon, LayersIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { AddSourceAction } from '@/components/add-source-action'
import { DropPatternDialog } from '@/components/drop-pattern-dialog'
import { InfoTip } from '@/components/info-tip'
import { LogExplorer } from '@/components/log-explorer'
import { LogHistogram } from '@/components/log-histogram'
import { LogSearchDialog } from '@/components/log-search-dialog'
import { SourceFilter } from '@/components/source-filter'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  LOG_DEFAULT,
  type LogsState,
  logsHref,
  plainLogText,
  searchablePhrase,
  withTerm,
} from '@/lib/logs'
import { choiceEntries } from '@/lib/period'
import { cn } from '@/lib/utils'
import { loadAreaSetup } from '@/server/area-setup'
import { loadLogs } from '@/server/logs'
import { AreaProducts, AreaProductsPage } from './area-start'
import { LogsStartView } from './area-start-views'
import { LogsTabs } from './logs-tabs'
import { PeriodNav, periodWords } from './period-nav'

/**
 * Logs, as closed in the Logs canvas: one search box over every line, a
 * histogram by level, Live, and the saved searches on the left (one with
 * Alert on is the "Log alert" emergency). Every product (`projectIds` null),
 * a group or one product.
 */
export async function LogsView({
  orgId,
  projectIds,
  path,
  scope,
  state,
  canManage,
  product,
}: {
  orgId: string
  projectIds: string[] | null
  /** "/all/logs", "/g/<slug>/logs", "/p/<slug>/logs". */
  path: string
  /** For the browser's requests: `all`, `g:<slug>` or `p:<slug>`. */
  scope: string
  state: LogsState
  canManage: boolean
  product?: { name: string; slug: string }
}) {
  const [data, t, locale, format] = await Promise.all([
    loadLogs(orgId, projectIds, state),
    getTranslations('logsArea'),
    getLocale(),
    getFormatter(),
  ])
  const number = new Intl.NumberFormat(locale)
  const several = data.projects.length > 1

  const setup = await loadAreaSetup(orgId, data.projects, 'logs')
  if (!data.anyLine && !setup.some((s) => s.state === 'sending')) {
    const [first] = setup
    if (product && first)
      return (
        <div className="flex flex-col gap-4">
          <LogsTabs slug={product.slug} current="lines" />
          <LogsStartView orgId={orgId} product={product} setup={first} />
        </div>
      )
    return (
      <AreaProductsPage title={t('title')} intro={t('intro')}>
        <AreaProducts area="logs" setup={setup} folded={false} />
      </AreaProductsPage>
    )
  }

  // The summary on top: lines by level, each a filter, and what repeats most.
  const withoutLevel = state.q
    .replace(/(^|\s)-?(level|severity)(:|>=|<=|>|<)\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const levelHref = (term: string | null) =>
    logsHref(path, state, { q: [term, withoutLevel].filter(Boolean).join(' ') })
  const counts = data.levels
  const levels = [
    { id: 'error', term: 'level>=error', count: counts.error, dot: 'bg-error' },
    { id: 'warn', term: 'level:warn', count: counts.warn, dot: 'bg-warn' },
    { id: 'info', term: 'level<warn', count: counts.info, dot: 'bg-muted-foreground' },
  ] as const
  const levelNow = levels.find((l) => state.q.split(/\s+/).includes(l.term))?.id ?? null
  const phraseOf = (message: string) => `"${searchablePhrase(message)}"`
  const now = new Date()
  const words = await periodWords(data.period, data.timeZone)

  const kept =
    data.retention.min === data.retention.max
      ? t('kept', { days: data.retention.min })
      : t('keptRange', { min: data.retention.min, max: data.retention.max })
  const intro = product ? t('introProduct', { name: product.name }) : t('intro')

  const header = (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-1 text-sm">
          <span className="font-semibold tabular-nums">
            {t('lines', { count: data.total, formatted: number.format(data.total) })}
          </span>{' '}
          <span className="text-muted-foreground">{words.in}</span>
          {(state.health || data.hiddenHealthChecks > 0) && (
            <>
              {' · '}
              <span className="text-muted-foreground">
                {state.health
                  ? t('health.shown')
                  : t('health.hidden', {
                      count: data.hiddenHealthChecks,
                      formatted: number.format(data.hiddenHealthChecks),
                    })}
              </span>{' '}
              <Link
                href={logsHref(path, state, { health: !state.health })}
                className="text-brand underline-offset-4 hover:underline"
              >
                {state.health ? t('health.hide') : t('health.show')}
              </Link>
              <InfoTip label={t('health.title')} title={t('health.title')}>
                {t('health.hint')}
              </InfoTip>
            </>
          )}
        </div>
        <ul className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-sm bg-error" />
            {t('levels.error')}
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-sm bg-warn" />
            {t('levels.warn')}
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-sm bg-muted-foreground" />
            {t('levels.info')}
          </li>
        </ul>
      </div>
      <LogHistogram
        bars={data.histogram.map((b) => ({ ...b, at: b.at.toISOString() }))}
        labels={{
          error: t('levels.error'),
          warn: t('levels.warn'),
          info: t('levels.info'),
          asTable: t('asTable'),
          time: t('list.time'),
        }}
        locale={locale}
        timeZone={data.timeZone}
        long={data.period.span !== '24h'}
      />
    </>
  )

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">
            {intro} {kept}
          </p>
          {product && <LogsTabs slug={product.slug} current="lines" />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {product && (
            <Button asChild variant="outline" size="sm">
              <Link href={`/p/${product.slug}/logs/setup`}>{t('setUp')}</Link>
            </Button>
          )}
          <PeriodNav
            choice={state.period}
            href={(period) => logsHref(path, state, { period })}
            timeZone={data.timeZone}
            kept={{ area: 'logs', projectIds: data.projects.map((p) => p.id) }}
          />
          <SourceFilter
            label={t('source')}
            all={t('allSources')}
            allHref={logsHref(path, state, { source: null })}
            current={data.source?.id ?? null}
            options={data.sources.map((s) => ({
              ...s,
              href: logsHref(path, state, { source: s.id }),
            }))}
          />
          <AddSourceAction
            area="logs"
            products={data.projects.map((p) => ({ slug: p.slug, name: p.name }))}
            label={t('addSource')}
            pick={t('addSourceTo')}
          />
        </div>
      </div>

      {!data.complete && (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('incomplete')}
        </p>
      )}
      {data.unknownProducts.length > 0 && (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('unknownProduct', { names: data.unknownProducts.join(', ') })}
        </p>
      )}

      <section aria-labelledby="logs-summary" className="flex flex-col gap-3">
        <h2 id="logs-summary" className="sr-only">
          {t('summary.title')}
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav aria-label={t('summary.levels')} className="flex flex-wrap gap-2">
            {levels.map((l) => (
              <Link
                key={l.id}
                href={levelHref(levelNow === l.id ? null : l.term)}
                aria-current={levelNow === l.id ? 'true' : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm hover:bg-secondary',
                  levelNow === l.id && 'border-foreground/40 bg-secondary',
                )}
              >
                <span aria-hidden className={cn('size-2.5 rounded-sm', l.dot)} />
                <span className="font-semibold tabular-nums">{number.format(l.count)}</span>
                <span className="text-muted-foreground">
                  {t(`summary.${l.id}`, { count: l.count })}
                </span>
              </Link>
            ))}
          </nav>
          <Button asChild variant="outline" size="sm">
            <Link
              href={logsHref(path, state, { patterns: !state.patterns })}
              aria-pressed={state.patterns}
            >
              <LayersIcon aria-hidden />
              {state.patterns ? t('patterns.hide') : t('patterns.show')}
            </Link>
          </Button>
        </div>
        {data.patterns && (
          <Card>
            <CardHeader>
              <CardTitle>
                <h3 className="flex items-center gap-1 text-base font-semibold">
                  {t('patterns.title')}
                  <InfoTip label={t('patterns.title')} title={t('patterns.title')}>
                    {t('patterns.hint')}
                  </InfoTip>
                </h3>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {data.patterns.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('patterns.none')}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border">
                  {data.patterns.map((p) => {
                    const share = data.total > 0 ? p.count / data.total : 0
                    return (
                      <li key={p.id} className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0">
                        <span className="flex items-start gap-2">
                          <span className="w-16 shrink-0 text-right font-semibold tabular-nums">
                            {number.format(p.count)}
                          </span>
                          <span className="line-clamp-2 min-w-0 font-mono text-sm break-all">
                            {plainLogText(p.example)}
                          </span>
                        </span>
                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-18 text-xs text-muted-foreground">
                          <span>
                            {t('patterns.share', {
                              percent: share < 0.01 && share > 0 ? '<1' : Math.round(share * 100),
                            })}
                          </span>
                          {p.errors > 0 && (
                            <span className="text-error">
                              {t('patterns.errors', { count: p.errors })}
                            </span>
                          )}
                          {p.warnings > 0 && (
                            <span className="text-warn">
                              {t('patterns.warnings', { count: p.warnings })}
                            </span>
                          )}
                          <span>
                            {t('summary.last', { ago: format.relativeTime(p.last, now) })}
                          </span>
                          {several && p.products.length > 0 && (
                            <span>{p.products.map((x) => x.name).join(', ')}</span>
                          )}
                          {p.services.length > 0 && <span>{p.services.join(', ')}</span>}
                        </span>
                        <span className="flex flex-wrap items-center gap-1 pl-16 sm:pl-18">
                          <Button asChild variant="ghost" size="sm">
                            <Link
                              href={logsHref(path, state, {
                                q: withTerm(state.q, `pattern:${p.id}`),
                                patterns: false,
                              })}
                            >
                              <FilterIcon aria-hidden />
                              {t('patterns.only')}
                            </Link>
                          </Button>
                          <Button asChild variant="ghost" size="sm">
                            <Link
                              href={logsHref(path, state, {
                                q: withTerm(state.q, `-pattern:${p.id}`),
                              })}
                            >
                              <EyeOffIcon aria-hidden />
                              {t('patterns.hideOne')}
                            </Link>
                          </Button>
                          {canManage && p.sources.length > 0 && (
                            <DropPatternDialog
                              pattern={p.id}
                              example={plainLogText(p.example)}
                              sources={p.sources}
                              labels={{
                                trigger: t('patterns.drop'),
                                triggerLabel: t('patterns.dropLabel', {
                                  example: plainLogText(p.example).slice(0, 60),
                                }),
                                title: t('patterns.dropTitle'),
                                body: t('patterns.dropBody'),
                                sources: t('patterns.dropSources'),
                                confirm: t('patterns.dropConfirm'),
                                cancel: t('patterns.cancel'),
                              }}
                            />
                          )}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        )}
        {data.problems.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>
                <h3 className="text-base font-semibold">{t('summary.repeating')}</h3>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="flex flex-col divide-y divide-border">
                {data.problems.map((p) => (
                  <li key={`${p.projectId}:${p.level}:${p.service}:${p.message}`}>
                    <Link
                      href={logsHref(path, state, {
                        q: [
                          phraseOf(p.message),
                          several && p.product.slug ? `product:${p.product.slug}` : '',
                        ]
                          .filter(Boolean)
                          .join(' '),
                      })}
                      className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 hover:text-brand"
                    >
                      <span className="flex items-start gap-2">
                        <Badge
                          variant="secondary"
                          className={cn(
                            'shrink-0 font-mono',
                            p.level === 'error' ? 'text-error' : 'text-warn',
                          )}
                        >
                          {t(`levels.${p.level}`)}
                        </Badge>
                        <span className="line-clamp-2 min-w-0 font-mono text-sm break-all">
                          {plainLogText(p.message)}
                        </span>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {t('summary.times', { count: p.count, formatted: number.format(p.count) })}
                        {' · '}
                        {t('summary.last', { ago: format.relativeTime(p.last, now) })}
                        {several && p.product.name ? ` · ${p.product.name}` : ''}
                        {p.service ? ` · ${p.service}` : ''}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <Card className="order-2 h-fit lg:order-1">
          <CardHeader>
            <CardTitle>
              <h2 className="text-base font-semibold">{t('saved.title')}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {data.searches.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('saved.none')}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {data.searches.map((s) => {
                  const current = s.query === state.q
                  return (
                    <li
                      key={s.id}
                      className={cn(
                        'flex items-start gap-1 rounded-lg p-2',
                        current && 'bg-secondary',
                      )}
                    >
                      <Link
                        href={logsHref(path, state, { q: s.query })}
                        aria-current={current ? 'true' : undefined}
                        className="flex min-w-0 flex-1 flex-col gap-0.5"
                      >
                        <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                          {s.name}
                          {s.alert && (
                            <Badge variant="secondary" className="gap-1">
                              <BellRingIcon aria-hidden className="size-3" />
                              {t('saved.alert')}
                            </Badge>
                          )}
                        </span>
                        <span className="truncate font-mono text-xs text-muted-foreground">
                          {s.query}
                        </span>
                      </Link>
                      <LogSearchDialog
                        query={s.query}
                        search={{ id: s.id, name: s.name, query: s.query, alert: s.alert }}
                        canAlert={canManage}
                      />
                    </li>
                  )
                })}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">{t('saved.note')}</p>
          </CardContent>
        </Card>

        <div className="order-1 min-w-0 lg:order-2">
          <LogExplorer
            initial={data.lines}
            scope={scope}
            q={state.q}
            period={choiceEntries(state.period, LOG_DEFAULT)}
            source={data.source?.id ?? null}
            health={state.health}
            path={path}
            liveDefault={state.live}
            several={several}
            locale={locale}
            timeZone={data.timeZone}
            withDate={data.period.span !== '24h'}
            saveButton={<LogSearchDialog query={state.q} canAlert={canManage} />}
            header={header}
            labels={{
              search: t('list.search'),
              searchPlaceholder: t('list.searchPlaceholder'),
              searchButton: t('list.searchButton'),
              live: t('list.live'),
              liveOn: t('list.liveOn'),
              paused: t('list.paused'),
              backToTop: t('list.backToTop'),
              newLines: t('list.newLines'),
              loadOlder: t('list.loadOlder'),
              noOlder: t('list.noOlder'),
              loading: t('list.loading'),
              failed: t('list.failed'),
              attributes: t('list.attributes'),
              resource: t('list.resource'),
              trace: t('list.trace'),
              traceLines: t('list.traceLines'),
              openTrace: t('list.openTrace'),
              errorsInTrace: t('list.errorsInTrace'),
              span: t('list.span'),
              request: t('list.request'),
              requestLines: t('list.requestLines'),
              scope: t('list.scope'),
              masked: t('list.masked'),
              addToSearch: t('list.addToSearch'),
              empty: state.q ? t('list.noMatch') : t('list.empty'),
              time: t('list.time'),
              level: t('list.level'),
              source: t('source'),
              service: t('list.service'),
              product: t('list.product'),
              message: t('list.message'),
            }}
          />
        </div>
      </div>
      {several && <AreaProducts area="logs" setup={setup} folded />}
    </div>
  )
}
