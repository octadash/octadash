import { opensArea, type TrafficDimension, type TrafficFilter } from '@octadash/db'
import { ArrowRightIcon, DiamondIcon, FilterIcon, XIcon } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AddSourceAction } from '@/components/add-source-action'
import { ChartNotesDialog } from '@/components/chart-notes-dialog'
import { GoalDialog } from '@/components/goal-forms'
import { InfoTip } from '@/components/info-tip'
import { MetricChart } from '@/components/metric-chart'
import { SourceFilter } from '@/components/source-filter'
import { TrafficCard, type TrafficContext } from '@/components/traffic-lists'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { WebVitalsCard } from '@/components/web-vitals-card'
import { formatMoney } from '@/lib/money'
import { type PeriodChoice, percentChange } from '@/lib/period'
import { flagOf, pageTime, type TrafficMetric, trafficHref, withFilters } from '@/lib/traffic'
import { cn } from '@/lib/utils'
import { loadAreaSetup } from '@/server/area-setup'
import { noteMarks } from '@/server/chart-notes'
import { deployMarks } from '@/server/deploys'
import { requireOrg } from '@/server/session'
import { loadTraffic, TRAFFIC_CARDS } from '@/server/traffic'
import { AreaProducts, AreaProductsPage } from './area-start'
import { TrafficStartView } from './area-start-views'
import { PeriodNav, periodWords } from './period-nav'
import { TrafficTabs } from './traffic-tabs'

/**
 * The Traffic page, as closed in the Traffic canvas: numbers on top that
 * switch the chart, the chart against the previous period, then lists with
 * bars. Any row filters the whole page (a chip on top). All products and
 * groups get a Products list first and show whose each page is. Bounce rate,
 * time on page and revenue per visitor sit beside the totals; they do not
 * switch the chart.
 */
export async function TrafficView({
  orgId,
  projectIds,
  path,
  scope,
  period: choice,
  metric,
  filters,
  group,
  product,
}: {
  orgId: string
  projectIds: string[] | null
  /** "/all/traffic", "/g/<slug>/traffic", "/p/<slug>/traffic". */
  path: string
  /** For "Details": `all`, `g:<slug>`, `p:<slug>`. */
  scope: string
  period: PeriodChoice
  metric: TrafficMetric
  filters: TrafficFilter[]
  group?: string
  product?: { id?: string; name: string; slug: string }
}) {
  const { areas } = await requireOrg()
  const [data, t, locale] = await Promise.all([
    loadTraffic(orgId, projectIds, choice, filters, new Date(), opensArea(areas, 'money')),
    getTranslations('traffic'),
    getLocale(),
  ])
  const number = new Intl.NumberFormat(locale)
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const percent = new Intl.NumberFormat(locale, { style: 'percent' })
  const percent2 = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const state = { period: choice, metric, filters }
  const importedDay = (day: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date(`${day}T12:00:00Z`),
    )
  const several = data.projects.length > 1
  const [words, deploys, notes] = await Promise.all([
    periodWords(data.period, data.timeZone),
    deployMarks(orgId, data.projects, data.period.from, data.period.to, { withProduct: several }),
    noteMarks(orgId, data.projects, data.period.from, data.period.to, { withProduct: several }),
  ])
  const names = Object.fromEntries(data.projects.map((p) => [p.id, p.name]))
  const origins = Object.fromEntries(data.sources.map((s) => [s.id, s.name]))
  const { totals, previous } = data
  const perVisitor = (s: { pageviews: number; visitors: number }) =>
    s.visitors > 0 ? s.pageviews / s.visitors : 0

  const context: TrafficContext = {
    path,
    scope,
    state,
    products: names,
    origins,
    several,
    totalVisitors: totals.visitors,
  }
  const listOf = (dimension: TrafficDimension) => ({
    dimension,
    rows: data.lists[dimension]?.rows ?? [],
    total: data.lists[dimension]?.total ?? 0,
  })

  const setup = await loadAreaSetup(orgId, data.projects, 'traffic')
  if (totals.visitors === 0 && filters.length === 0 && !setup.some((s) => s.state === 'sending')) {
    const [first] = setup
    if (product && first)
      return (
        <div className="flex flex-col gap-6">
          {product.id && (
            <TrafficTabs orgId={orgId} projectId={product.id} slug={product.slug} current="site" />
          )}
          <TrafficStartView orgId={orgId} product={product} setup={first} />
        </div>
      )
    return (
      <AreaProductsPage title={t('title')} intro={group ? t('introGroup', { group }) : t('intro')}>
        <AreaProducts area="traffic" setup={setup} folded={false} />
      </AreaProductsPage>
    )
  }

  const filterName = (f: TrafficFilter) => {
    const v = f.value
    if (f.dimension === 'goal') {
      return `${t('dimensions.goal')}: ${data.goals.find((g) => g.id === v)?.name ?? t('values.unknown')}`
    }
    const value =
      f.dimension === 'product'
        ? (names[v] ?? v)
        : f.dimension === 'origin'
          ? (origins[v] ?? t('values.unknown'))
          : f.dimension === 'channel' && t.has(`values.channel.${v}`)
            ? t(`values.channel.${v}`)
            : f.dimension === 'source' && !v
              ? t('values.direct')
              : f.dimension === 'country' && v
                ? `${flagOf(v)} ${new Intl.DisplayNames([locale], { type: 'region' }).of(v) ?? v}`
                : (f.dimension === 'device' || f.dimension === 'screen') &&
                    t.has(`values.${f.dimension}.${v}`)
                  ? t(`values.${f.dimension}.${v}`)
                  : v || t('values.none')
    return `${t(`dimensions.${f.dimension}`)}: ${value}`
  }

  const change = (now: number, before: number) => {
    const c = percentChange(now, before)
    return c === null
      ? null
      : { text: `${c > 0 ? '↑' : c < 0 ? '↓' : ''} ${Math.abs(c)}%`, up: c > 0, down: c < 0, c }
  }
  const tiles: { id: TrafficMetric; value: string; delta: ReturnType<typeof change> }[] = [
    {
      id: 'visitors',
      value: number.format(totals.visitors),
      delta: change(totals.visitors, previous.visitors),
    },
    {
      id: 'pageviews',
      value: number.format(totals.pageviews),
      delta: change(totals.pageviews, previous.pageviews),
    },
    {
      id: 'perVisitor',
      value: decimal.format(perVisitor(totals)),
      delta: change(perVisitor(totals), perVisitor(previous)),
    },
  ]

  const metricOf = (p: { visitors: number; pageviews: number } | undefined) =>
    p === undefined
      ? null
      : metric === 'visitors'
        ? p.visitors
        : metric === 'pageviews'
          ? p.pageviews
          : Math.round(perVisitor(p) * 100) / 100
  const offset = data.previousSeries.length - data.series.length
  const points = data.series.map((p, i) => ({
    at: p.at.toISOString(),
    current: metricOf(p),
    previous: metricOf(data.previousSeries[i + offset]),
  }))

  const subtitle = product
    ? t('introOne', {
        product: product.name,
        count: data.sources.length,
        sources: data.sources.map((s) => s.name).join(', '),
      })
    : group
      ? t('introGroup', { group })
      : t('intro')

  return (
    <div className="flex flex-col gap-6">
      {product?.id && (
        <TrafficTabs orgId={orgId} projectId={product.id} slug={product.slug} current="site" />
      )}
      <div className="flex flex-col items-start gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{subtitle}</p>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span className="flex items-center gap-2">
            <span aria-hidden className="size-2 rounded-full bg-ok" />
            {t('online', { count: data.online })}
          </span>
          {product && (
            <Link
              href={`/p/${product.slug}/traffic/setup`}
              className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              {t('setUpLink')}
            </Link>
          )}
          <SourceFilter
            label={t('source')}
            all={t('allSources')}
            allHref={trafficHref(path, state, {
              filters: filters.filter((f) => f.dimension !== 'origin'),
            })}
            current={filters.find((f) => f.dimension === 'origin')?.value ?? null}
            options={data.sources.map((s) => ({
              id: s.id,
              name: s.name,
              product: names[s.project_id] ?? '',
              href: trafficHref(path, state, {
                filters: withFilters(filters, [{ dimension: 'origin', value: s.id }]),
              }),
            }))}
          />
          <AddSourceAction
            area="traffic"
            products={data.projects.map((p) => ({ slug: p.slug, name: p.name }))}
            label={t('addSource')}
            pick={t('addSourceTo')}
          />
        </div>
      </div>

      {data.signals.length > 0 && (
        <section
          aria-label={t('signals.label')}
          className="flex flex-col gap-1 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm"
        >
          {data.signals.map((s) => (
            <p key={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <DiamondIcon className="size-3 shrink-0 fill-current text-warn" aria-hidden />
              <span>
                {t('signals.pageviewsDropped', {
                  product: s.product,
                  count: s.count,
                  expected: s.expected,
                  percent: s.percent,
                })}
              </span>
              <Link href={s.href} className="text-brand underline underline-offset-2">
                {t('signals.see')}
              </Link>
            </p>
          ))}
        </section>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <PeriodNav
          choice={choice}
          href={(period) => trafficHref(path, state, { period })}
          timeZone={data.timeZone}
        />
        <ChartNotesDialog
          products={data.projects.map((p) => ({ id: p.id, name: p.name }))}
          notes={notes.map((n) => ({
            id: n.id,
            at: n.at.toISOString(),
            text: n.text,
            product: n.projectId
              ? (data.projects.find((p) => p.id === n.projectId)?.name ?? null)
              : null,
          }))}
          timeZone={data.timeZone}
          locale={locale}
        />
        <p className="text-sm text-muted-foreground">
          {t('compared', { period: words.previous })}
          {totals.bots > 0 && ` · ${t('bots', { count: totals.bots })}`}
        </p>
      </div>

      <section
        aria-label={t('filtersLabel')}
        className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm"
      >
        <span className="flex items-center gap-1.5 font-medium">
          <FilterIcon aria-hidden className="size-4 text-muted-foreground" />
          {t('filtersLabel')}
        </span>
        {filters.length === 0 ? (
          <span className="text-muted-foreground">{t('filterHint')}</span>
        ) : (
          <>
            <ul className="flex flex-wrap gap-2">
              {filters.map((f) => {
                const name = filterName(f)
                return (
                  <li key={f.dimension}>
                    <Link
                      href={trafficHref(path, state, {
                        filters: filters.filter((x) => x.dimension !== f.dimension),
                      })}
                      aria-label={t('removeFilter', { name })}
                      className="flex items-center gap-1.5 rounded-full border border-brand/50 bg-brand/10 px-2.5 py-0.5 hover:bg-brand/20"
                    >
                      {name}
                      <XIcon aria-hidden className="size-3.5" />
                    </Link>
                  </li>
                )
              })}
            </ul>
            <Link
              href={trafficHref(path, state, { filters: [] })}
              className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              {t('clear')}
            </Link>
          </>
        )}
      </section>

      {!data.complete && (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('incomplete')}
        </p>
      )}

      <section
        aria-label={t('tiles.label')}
        className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"
      >
        {tiles.map((tile) => (
          <Link
            key={tile.id}
            href={trafficHref(path, state, { metric: tile.id })}
            aria-current={tile.id === metric ? 'true' : undefined}
            className={cn(
              'flex flex-col gap-1 rounded-xl border bg-card p-4 hover:border-brand focus-visible:border-brand',
              tile.id === metric ? 'border-brand ring-1 ring-brand' : 'border-border',
            )}
          >
            <span className="text-sm text-muted-foreground">{t(`tiles.${tile.id}`)}</span>
            <span className="flex items-baseline gap-2">
              <span className="font-display text-2xl font-semibold tabular-nums">{tile.value}</span>
              {tile.delta && (
                <span
                  className={cn(
                    'text-sm tabular-nums',
                    tile.delta.up ? 'text-ok' : 'text-muted-foreground',
                  )}
                >
                  {tile.delta.text}
                  <span className="sr-only"> {t('change', { change: tile.delta.c })}</span>
                </span>
              )}
            </span>
          </Link>
        ))}
        <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4">
          <span className="flex items-center gap-1 text-sm text-muted-foreground">
            {t('tiles.returning')}
            <InfoTip label={t('returningInfoLabel')} title={t('tiles.returning')}>
              {t('returningInfo')}
            </InfoTip>
          </span>
          <span className="font-display text-2xl font-semibold tabular-nums">
            {totals.returning === null ? '—' : percent.format(totals.returning)}
          </span>
          <span className="text-xs text-muted-foreground">
            {data.counting > 0
              ? t('returningSome', { count: data.counting, total: data.sources.length })
              : t('returningNone')}
          </span>
        </div>
        <StatTile
          label={t('tiles.bounce')}
          info={{ label: t('bounceInfoLabel'), text: t('bounceInfo') }}
          value={totals.bounce === null ? '—' : percent.format(totals.bounce)}
          delta={
            totals.bounce !== null && previous.bounce !== null
              ? change(totals.bounce, previous.bounce)
              : null
          }
          better="down"
          changeLabel={(c) => t('change', { change: c })}
        />
        <StatTile
          label={t('tiles.timeOnPage')}
          info={{ label: t('timeInfoLabel'), text: t('timeInfo') }}
          value={totals.timeOnPage === null ? '—' : pageTime(locale, totals.timeOnPage)}
          note={totals.timeOnPage === null ? t('timeNone') : undefined}
          delta={
            totals.timeOnPage !== null && previous.timeOnPage !== null
              ? change(totals.timeOnPage, previous.timeOnPage)
              : null
          }
          better="up"
          changeLabel={(c) => t('change', { change: c })}
        />
        {data.revenuePerVisitor !== null && (
          <StatTile
            label={t('tiles.revenuePerVisitor')}
            info={{ label: t('revenueInfoLabel'), text: t('revenueInfo') }}
            value={
              data.revenuePerVisitor === 'filtered'
                ? '—'
                : formatMoney(data.revenuePerVisitor.value, data.revenuePerVisitor.currency, locale)
            }
            note={data.revenuePerVisitor === 'filtered' ? t('revenueFiltered') : undefined}
            delta={null}
            better="up"
            changeLabel={(c) => t('change', { change: c })}
          />
        )}
      </section>

      <MetricChart
        metrics={[{ id: metric, label: t(`tiles.${metric}`), unit: 'count', points }]}
        marks={[
          ...deploys.marks.map((m) => ({
            at: m.at.toISOString(),
            label: m.label,
            kind: 'deploy' as const,
          })),
          ...notes.map((n) => ({ at: n.at.toISOString(), label: n.label, kind: 'note' as const })),
        ]}
        labels={{
          current: t('chart.current'),
          previous: t('chart.previous'),
          emergency: t('chart.emergency'),
          deploy: t('chart.deploy'),
          note: t('chart.note'),
          marks: t('chart.marks'),
          asTable: t('chart.asTable'),
          time: t('chart.time'),
        }}
        locale={locale}
        timeZone={data.timeZone}
        bucket={data.period.bucket}
        span={data.period.span}
      />
      {data.imported && (
        <p className="-mt-2 text-xs text-muted-foreground">
          {t(data.imported.counted ? 'imported.counted' : 'imported.filtered', {
            from: importedDay(data.imported.firstDay),
            to: importedDay(data.imported.lastDay),
          })}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {several && (
          <TrafficCard
            title={t('products')}
            lists={[listOf('product')]}
            context={context}
            note={[
              t('productsFoot', {
                shown: data.lists.product?.rows.length ?? 0,
                total: data.projects.length,
              }),
              data.without.length > 0 ? t('productsWithout', { count: data.without.length }) : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        )}
        {data.lists.origin && (
          <TrafficCard
            title={t('origins')}
            lists={[listOf('origin')]}
            context={context}
            note={t('originsFoot')}
          />
        )}
        <TrafficCard
          title={t('cards.sources')}
          lists={TRAFFIC_CARDS.sources.map(listOf)}
          context={context}
        />
        <TrafficCard
          title={t('cards.pages')}
          lists={TRAFFIC_CARDS.pages.map(listOf)}
          context={context}
        />
        <TrafficCard
          title={t('cards.places')}
          lists={TRAFFIC_CARDS.places.map(listOf)}
          context={context}
        />
        <TrafficCard
          title={t('cards.devices')}
          lists={TRAFFIC_CARDS.devices.map(listOf)}
          context={context}
        />
      </div>

      <Card className="gap-3" aria-labelledby="traffic-goals-title">
        <CardHeader>
          <h2 id="traffic-goals-title" className="text-base font-semibold">
            {t('goals.title')}
          </h2>
          <CardDescription>{t('goals.intro')}</CardDescription>
          {product && (
            <CardAction>
              <GoalDialog
                goal={{ slug: product.slug, name: '', kind: 'page', match: '' }}
                pages={(data.lists.page?.rows ?? []).map((r) => r.value)}
                events={data.events}
              />
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          {data.goals.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {product ? t('goals.empty') : t('goals.emptyMany')}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {data.goals.map((goal) => {
                const slug = data.projects.find((p) => p.id === goal.projectId)?.slug ?? ''
                const active = filters.some((f) => f.dimension === 'goal' && f.value === goal.id)
                return (
                  <li key={goal.id} className="flex items-center gap-2">
                    <Link
                      href={trafficHref(path, state, {
                        filters: withFilters(filters, [{ dimension: 'goal', value: goal.id }]),
                      })}
                      aria-current={active ? 'true' : undefined}
                      aria-label={t('goals.filter', { name: goal.name })}
                      className={cn(
                        'group flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60',
                        active && 'bg-brand/10',
                      )}
                    >
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium group-hover:underline">
                          {several ? `${names[goal.projectId] ?? ''} · ${goal.name}` : goal.name}
                        </span>
                        <span className="truncate font-mono text-xs text-muted-foreground">
                          {t(`goals.kinds.${goal.kind}`)} {goal.match}
                        </span>
                      </span>
                      <span className="text-right tabular-nums">
                        {t('goals.visitors', { count: goal.visitors })}
                      </span>
                      <span className="w-14 text-right text-muted-foreground tabular-nums">
                        {goal.rate === null ? '—' : percent2.format(goal.rate)}
                      </span>
                    </Link>
                    <GoalDialog
                      goal={{
                        id: goal.id,
                        slug,
                        name: goal.name,
                        kind: goal.kind,
                        match: goal.match,
                      }}
                      pages={(data.lists.page?.rows ?? []).map((r) => r.value)}
                      events={data.events}
                    />
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>
      {data.vitals && (
        <WebVitalsCard
          vitals={data.vitals}
          products={names}
          several={several}
          pageHref={(page) =>
            trafficHref(path, state, {
              filters: withFilters(filters, [{ dimension: 'page', value: page }]),
            })
          }
        />
      )}

      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex max-w-2xl flex-col gap-1">
            <h2 className="text-base font-semibold">{t('events.title')}</h2>
            <p className="text-sm text-muted-foreground">
              {t.rich('events.body', {
                code: (chunks) => (
                  <code className="rounded bg-muted px-1 font-mono text-xs">{chunks}</code>
                ),
              })}
            </p>
          </div>
          <Button asChild variant="outline">
            <Link href={path.replace(/\/traffic$/, '/usage')}>
              {t('events.open')}
              <ArrowRightIcon data-icon="inline-end" aria-hidden />
            </Link>
          </Button>
        </CardContent>
      </Card>
      {several && <AreaProducts area="traffic" setup={setup} folded />}
    </div>
  )
}

/** A total beside the ones that switch the chart: its own "i", a change that knows which way is good. */
function StatTile({
  label,
  info,
  value,
  note,
  delta,
  better,
  changeLabel,
}: {
  label: string
  info: { label: string; text: string }
  value: string
  note?: string
  delta: { text: string; up: boolean; down: boolean; c: number } | null
  better: 'up' | 'down'
  changeLabel: (change: number) => string
}) {
  const good = delta && (better === 'up' ? delta.up : delta.down)
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4">
      <span className="flex items-center gap-1 text-sm text-muted-foreground">
        {label}
        <InfoTip label={info.label} title={label}>
          {info.text}
        </InfoTip>
      </span>
      <span className="flex items-baseline gap-2">
        <span className="font-display text-2xl font-semibold tabular-nums">{value}</span>
        {delta && (
          <span className={cn('text-sm tabular-nums', good ? 'text-ok' : 'text-muted-foreground')}>
            {delta.text}
            <span className="sr-only"> {changeLabel(delta.c)}</span>
          </span>
        )}
      </span>
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </div>
  )
}
