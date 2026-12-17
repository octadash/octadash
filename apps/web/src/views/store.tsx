import { ArrowRightIcon, ClockIcon, SmartphoneIcon, TriangleAlertIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { MetricChart } from '@/components/metric-chart'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { dayStart, type PeriodChoice, type Preset, percentChange, periodHref } from '@/lib/period'
import { flagOf } from '@/lib/traffic'
import { managesOrg } from '@/server/session'
import { appState, loadStore, rate, storeConnections } from '@/server/stores'
import { PeriodNav, periodWords } from './period-nav'
import { TrafficTabs } from './traffic-tabs'

/** The store pages read days (the stores send them late): PERIOD_LISTS.stores. */
export const STORE_DEFAULT: Preset = '30d'

/** Apple's source words, by the key the page translates them with. */
const SOURCES: Record<string, string> = {
  'app store search': 'search',
  'app store browse': 'browse',
  'app referrer': 'app',
  'web referrer': 'web',
  'app clip': 'appClip',
  notification: 'notification',
  'institutional purchase': 'institutional',
  unavailable: 'unknown',
}

/**
 * A product's App Store: the store funnel by day (impressions, product page
 * views, downloads, and the conversion between them), downloads by country
 * and by where people found the app, and sessions, devices and crashes by
 * version. Before there is data, it says what is missing: an account, the
 * app's product, or Apple still making the first reports.
 */
export async function StoreView({
  orgId,
  product,
  choice,
}: {
  orgId: string
  product: { id: string; name: string; slug: string }
  choice: PeriodChoice
}) {
  const [data, connections, t, format, locale] = await Promise.all([
    loadStore(orgId, [product.id], choice),
    storeConnections(orgId),
    getTranslations('storeArea'),
    getFormatter(),
    getLocale(),
  ])
  const path = `/p/${product.slug}/traffic/store`
  const number = new Intl.NumberFormat(locale)
  const percent = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)}%`
  const tabs = (
    <TrafficTabs orgId={orgId} projectId={product.id} slug={product.slug} current="store" />
  )
  const header = (
    <div className="flex flex-col gap-1">
      <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
      <p className="inline-flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        {t('intro', { product: product.name })}
        <InfoTip label={t('infoLabel')} title={t('title')}>
          {t('info')}
        </InfoTip>
      </p>
    </div>
  )

  // Nothing to read yet: say what is missing, and where to do it.
  if (data.apps.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        {tabs}
        {header}
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SmartphoneIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('noApp.title')}</h2>
            </EmptyTitle>
            <EmptyDescription>
              {connections.length === 0 ? t('noApp.noAccount') : t('noApp.pick')}
            </EmptyDescription>
          </EmptyHeader>
          {(await managesOrg()) && (
            <div className="flex flex-wrap justify-center gap-2">
              {connections.length === 0 ? (
                <Button asChild>
                  <Link href="/settings/integrations">{t('noApp.connect')}</Link>
                </Button>
              ) : (
                connections.map((c) => (
                  <Button key={c.id} asChild variant="outline">
                    <Link href={`/settings/integrations/${c.id}`}>
                      {t('noApp.open', { account: c.name })}
                    </Link>
                  </Button>
                ))
              )}
            </div>
          )}
        </Empty>
      </div>
    )
  }

  const through = data.apps
    .map((a) => a.dataThrough)
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1)
  const day = (value: string) =>
    format.dateTime(new Date(`${value}T12:00:00Z`), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })

  if (!through) {
    return (
      <div className="flex flex-col gap-6">
        {tabs}
        {header}
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ClockIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('waiting.title')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('waiting.body')}</EmptyDescription>
          </EmptyHeader>
          <ul className="flex flex-col gap-2 text-left text-sm">
            {data.apps.map((a) => {
              const state = appState(a)
              return (
                <li key={a.id} className="flex items-start gap-2">
                  {state === 'failing' ? (
                    <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-error" />
                  ) : (
                    <ClockIcon
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    />
                  )}
                  <span>
                    <span className="font-medium">{a.name}</span>{' '}
                    {state === 'failing'
                      ? t('waiting.failing', { error: a.requestError ?? '' })
                      : a.requestedAt
                        ? t('waiting.since', {
                            time: format.relativeTime(a.requestedAt, new Date()),
                          })
                        : t('waiting.soon')}
                  </span>
                </li>
              )
            })}
          </ul>
          <Button asChild variant="outline">
            <Link href={`/settings/integrations/${data.apps[0]?.connectionId ?? ''}`}>
              {t('waiting.account')}
            </Link>
          </Button>
        </Empty>
      </div>
    )
  }

  const { totals, previous } = data
  const words = await periodWords(data.period, data.timeZone)
  const downloads = totals.firstDownloads + totals.redownloads
  const downloadsBefore = previous.firstDownloads + previous.redownloads
  const daysWithData = data.days.filter((d) => d.sessions > 0 || d.activeDevices > 0).length
  const change = (now: number, before: number) => {
    const c = percentChange(now, before)
    return c === null ? null : `${c > 0 ? '↑' : c < 0 ? '↓' : ''} ${Math.abs(c)}%`
  }
  const steps = [
    {
      id: 'impressions',
      value: totals.impressions,
      before: previous.impressions,
    },
    { id: 'pageViews', value: totals.pageViews, before: previous.pageViews },
    { id: 'downloads', value: downloads, before: downloadsBefore },
  ] as const
  const stepRates = [rate(totals.pageViews, totals.impressions), rate(downloads, totals.pageViews)]

  // The chart: every day of the period, with the same day of the period before.
  const byDay = new Map(data.days.map((d) => [d.day, d]))
  const beforeByDay = new Map(data.previousDays.map((d) => [d.day, d]))
  const dayList: string[] = []
  for (
    let d = Date.parse(`${data.period.days.from}T00:00:00Z`);
    d <= Date.parse(`${data.period.days.to}T00:00:00Z`);
    d += 86_400_000
  )
    dayList.push(new Date(d).toISOString().slice(0, 10))
  const offset = Math.round(
    (Date.parse(`${data.period.days.from}T00:00:00Z`) -
      Date.parse(`${data.period.previousDays.from}T00:00:00Z`)) /
      86_400_000,
  )
  const series = (pickValue: (d: (typeof data.days)[number]) => number) =>
    dayList.map((dayKey) => {
      const before = new Date(Date.parse(`${dayKey}T00:00:00Z`) - offset * 86_400_000)
        .toISOString()
        .slice(0, 10)
      const now = byDay.get(dayKey)
      const old = beforeByDay.get(before)
      return {
        at: dayStart(dayKey, data.timeZone).toISOString(),
        current: dayKey > through ? null : now ? pickValue(now) : 0,
        previous: old ? pickValue(old) : null,
      }
    })
  const metrics = [
    {
      id: 'impressions',
      label: t('steps.impressions'),
      unit: 'count' as const,
      points: series((d) => d.impressions),
    },
    {
      id: 'pageViews',
      label: t('steps.pageViews'),
      unit: 'count' as const,
      points: series((d) => d.pageViews),
    },
    {
      id: 'downloads',
      label: t('steps.downloads'),
      unit: 'count' as const,
      points: series((d) => d.firstDownloads + d.redownloads),
    },
    {
      id: 'sessions',
      label: t('usage.sessions'),
      unit: 'count' as const,
      points: series((d) => d.sessions),
    },
    {
      id: 'crashes',
      label: t('usage.crashes'),
      unit: 'count' as const,
      points: series((d) => d.crashes),
    },
  ]
  const countryName = (code: string) => {
    if (!code) return t('unknown')
    try {
      return /^[A-Z]{2}$/i.test(code)
        ? (new Intl.DisplayNames([locale], { type: 'region' }).of(code.toUpperCase()) ?? code)
        : code
    } catch {
      return code
    }
  }
  const sourceName = (value: string) => {
    const key = SOURCES[value.toLowerCase()]
    return key ? t(`sources.${key}`) : value || t('unknown')
  }
  const list = (
    title: string,
    rows: { value: string; totals: number[] }[],
    label: (value: string) => string,
    icon?: (value: string) => string,
  ) => {
    const top = rows[0]?.totals[0] ?? 0
    return (
      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold">{title}</h2>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noRows')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{title}</TableHead>
                  <TableHead className="text-right">{t('steps.downloads')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.value}>
                    <TableCell className="relative">
                      <span
                        aria-hidden
                        className="absolute inset-y-1 left-0 rounded bg-brand/10"
                        style={{
                          width: `${top > 0 ? Math.max(2, ((r.totals[0] ?? 0) / top) * 100) : 0}%`,
                        }}
                      />
                      <span className="relative">
                        {icon ? `${icon(r.value)} ` : ''}
                        {label(r.value)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(r.totals[0] ?? 0)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      {tabs}
      <div className="flex flex-col gap-2">
        {header}
        <p className="text-sm text-muted-foreground">
          {t('through', { day: day(through), apps: data.apps.map((a) => a.name).join(', ') })}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <PeriodNav
          choice={choice}
          href={(period) => periodHref(path, period, STORE_DEFAULT)}
          timeZone={data.timeZone}
          periods="stores"
        />
        <p className="text-sm text-muted-foreground">{t('compared', { period: words.previous })}</p>
      </div>

      <section aria-labelledby="store-funnel" className="flex flex-col gap-3">
        <h2 id="store-funnel" className="inline-flex items-center gap-1 font-semibold">
          {t('funnel')}
          <InfoTip label={t('funnelInfoLabel')} title={t('funnel')}>
            {t('funnelInfo')}
          </InfoTip>
        </h2>
        <ol className="grid gap-3 md:grid-cols-[1fr_auto_1fr_auto_1fr] md:items-stretch">
          {steps.map((s, i) => (
            <li key={s.id} className="contents">
              <Card className="gap-1 py-4">
                <CardContent className="flex flex-col gap-1 px-4">
                  <span className="text-sm text-muted-foreground">{t(`steps.${s.id}`)}</span>
                  <span className="font-display text-3xl font-semibold tabular-nums">
                    {number.format(s.value)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {change(s.value, s.before) ?? t('noCompare')}
                    {s.id === 'downloads' &&
                      ` · ${t('downloadsSplit', {
                        first: number.format(totals.firstDownloads),
                        again: number.format(totals.redownloads),
                      })}`}
                  </span>
                </CardContent>
              </Card>
              {i < 2 && (
                <div className="flex items-center justify-center gap-1 text-sm text-muted-foreground md:flex-col">
                  <ArrowRightIcon aria-hidden className="size-4 rotate-90 md:rotate-0" />
                  <span>{t('stepRate', { rate: percent(stepRates[i] ?? null) })}</span>
                </div>
              )}
            </li>
          ))}
        </ol>
        <p className="text-sm">
          {t('conversion', { rate: percent(rate(downloads, totals.impressions)) })}
        </p>
      </section>

      <section aria-labelledby="store-usage" className="flex flex-col gap-3">
        <h2 id="store-usage" className="inline-flex items-center gap-1 font-semibold">
          {t('usage.title')}
          <InfoTip label={t('usage.infoLabel')} title={t('usage.title')}>
            {t('usage.info')}
          </InfoTip>
        </h2>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              id: 'sessions',
              value: number.format(totals.sessions),
              delta: change(totals.sessions, previous.sessions),
            },
            {
              id: 'devices',
              value: number.format(
                daysWithData > 0 ? Math.round(totals.activeDevices / daysWithData) : 0,
              ),
              delta: null,
            },
            {
              id: 'average',
              value:
                totals.sessions > 0
                  ? t('usage.seconds', {
                      seconds: Math.round(totals.sessionSeconds / totals.sessions),
                    })
                  : '–',
              delta: null,
            },
            {
              id: 'crashes',
              value: number.format(totals.crashes),
              delta: change(totals.crashes, previous.crashes),
            },
          ].map((tile) => (
            <Card key={tile.id} className="gap-1 py-4">
              <CardContent className="flex flex-col gap-1 px-4">
                <dt className="text-sm text-muted-foreground">{t(`usage.${tile.id}`)}</dt>
                <dd className="font-display text-2xl font-semibold tabular-nums">{tile.value}</dd>
                {tile.delta && <dd className="text-xs text-muted-foreground">{tile.delta}</dd>}
              </CardContent>
            </Card>
          ))}
        </dl>
        <p className="text-sm text-muted-foreground">
          {t('usage.installs', {
            installs: number.format(totals.installs),
            deletions: number.format(totals.deletions),
          })}
        </p>
      </section>

      <MetricChart
        metrics={metrics}
        marks={[]}
        labels={{
          current: words.title,
          previous: words.previous,
          emergency: '',
          asTable: t('asTable'),
          time: t('day'),
        }}
        locale={locale}
        timeZone={data.timeZone}
        bucket="day"
        span={data.period.days.count > 8 ? '30d' : '7d'}
      />

      <div className="grid gap-4 lg:grid-cols-2">
        {list(t('byCountry'), data.countries, countryName, (v) => flagOf(v.toUpperCase()))}
        {list(t('bySource'), data.sources, sourceName)}
      </div>

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold">{t('versions.title')}</h2>
        </CardHeader>
        <CardContent>
          {data.versions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('versions.empty')}</p>
          ) : (
            <Table scrollLabel={t('versions.title')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('versions.version')}</TableHead>
                  <TableHead className="text-right">{t('usage.sessions')}</TableHead>
                  <TableHead className="text-right">{t('versions.devices')}</TableHead>
                  <TableHead className="text-right">{t('usage.crashes')}</TableHead>
                  <TableHead className="text-right">{t('versions.perThousand')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.versions.map((v) => (
                  <TableRow key={v.version}>
                    <TableCell className="font-mono text-sm">{v.version || t('unknown')}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.sessions)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.devices)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.crashes)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {v.sessions > 0
                        ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
                            (v.crashes / v.sessions) * 1000,
                          )
                        : '–'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">{t('privacy')}</p>
    </div>
  )
}
