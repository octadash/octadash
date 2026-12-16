import {
  ArrowRightIcon,
  ClockIcon,
  SmartphoneIcon,
  StarIcon,
  TriangleAlertIcon,
} from 'lucide-react'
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
import { lastOf, loadPlay, playConnections, vitalsRate } from '@/server/play'
import { managesOrg } from '@/server/session'
import { appState, rate } from '@/server/stores'
import { PeriodNav, periodWords } from './period-nav'
import { TrafficTabs } from './traffic-tabs'

/** Google Play writes its files 3 to 7 days late: PERIOD_LISTS.stores. */
export const PLAY_DEFAULT: Preset = '30d'

/** Google's traffic source words, by the key the page translates them with. */
const SOURCES: Record<string, string> = {
  'google play search': 'search',
  'google play explore': 'explore',
  'third-party referrals': 'referrals',
  other: 'other',
}

/**
 * A product's Google Play: the store listing funnel by day (visitors and
 * acquisitions, by country and by source), installs, uninstalls and devices
 * with the app, crash and ANR rates by version (Android vitals), the rating
 * and the newest reviews, and the top issues. Before there is data, it says
 * what is missing: an account, the app's product, or Google's first files.
 */
export async function PlayView({
  orgId,
  product,
  choice,
}: {
  orgId: string
  product: { id: string; name: string; slug: string }
  choice: PeriodChoice
}) {
  const [data, connections, t, format, locale] = await Promise.all([
    loadPlay(orgId, [product.id], choice),
    playConnections(orgId),
    getTranslations('playArea'),
    getFormatter(),
    getLocale(),
  ])
  const path = `/p/${product.slug}/traffic/play`
  const number = new Intl.NumberFormat(locale)
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const percent = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)}%`
  /** A vitals share (0 to 1) as a percent with two decimals. */
  const share = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value * 100)}%`
  const tabs = (
    <TrafficTabs orgId={orgId} projectId={product.id} slug={product.slug} current="play" />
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
              const failing = appState(a) === 'failing'
              return (
                <li key={a.id} className="flex items-start gap-2">
                  {failing ? (
                    <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-error" />
                  ) : (
                    <ClockIcon
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    />
                  )}
                  <span className="wrap-anywhere">
                    <span className="font-medium">{a.name}</span>{' '}
                    {failing
                      ? t('waiting.failing', { error: a.requestError ?? '' })
                      : a.importedAt
                        ? t('waiting.noFiles')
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
  const change = (now: number, before: number) => {
    const c = percentChange(now, before)
    return c === null ? null : `${c > 0 ? '↑' : c < 0 ? '↓' : ''} ${Math.abs(c)}%`
  }
  const active = lastOf(data.days, (d) => d.activeDevices)
  const rating = lastOf(data.days, (d) => d.rating)
  const crashRate = vitalsRate(data.days, 'crashRate')
  const anrRate = vitalsRate(data.days, 'anrRate')
  const crashBefore = vitalsRate(data.previousDays, 'crashRate')
  const anrBefore = vitalsRate(data.previousDays, 'anrRate')
  const hasVitals = data.days.some((d) => d.vitalsUsers > 0)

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
    { id: 'visitors', label: t('steps.visitors'), points: series((d) => d.visitors) },
    { id: 'acquisitions', label: t('steps.acquisitions'), points: series((d) => d.acquisitions) },
    { id: 'installs', label: t('installs.installs'), points: series((d) => d.installs) },
    { id: 'uninstalls', label: t('installs.uninstalls'), points: series((d) => d.uninstalls) },
    { id: 'crashes', label: t('stability.crashes'), points: series((d) => d.crashes) },
    { id: 'anrs', label: t('stability.anrs'), points: series((d) => d.anrs) },
  ].map((m) => ({ ...m, unit: 'count' as const }))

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
    rows: { value: string; visitors: number; acquisitions: number }[],
    label: (value: string) => string,
    icon?: (value: string) => string,
  ) => {
    const top = rows[0]?.acquisitions || rows[0]?.visitors || 0
    return (
      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold">{title}</h2>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noRows')}</p>
          ) : (
            <Table scrollLabel={title}>
              <TableHeader>
                <TableRow>
                  <TableHead>{title}</TableHead>
                  <TableHead className="text-right">{t('steps.visitors')}</TableHead>
                  <TableHead className="text-right">{t('steps.acquisitions')}</TableHead>
                  <TableHead className="text-right">{t('conversionShort')}</TableHead>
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
                          width: `${top > 0 ? Math.max(2, ((r.acquisitions || r.visitors) / top) * 100) : 0}%`,
                        }}
                      />
                      <span className="relative">
                        {icon ? `${icon(r.value)} ` : ''}
                        {label(r.value)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(r.visitors)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(r.acquisitions)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {percent(rate(r.acquisitions, r.visitors))}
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
  const tile = (input: { id: string; label: string; value: string; note?: string | null }) => (
    <Card key={input.id} className="gap-1 py-4">
      <CardContent className="flex flex-col gap-1 px-4">
        <dt className="text-sm text-muted-foreground">{input.label}</dt>
        <dd className="font-display text-2xl font-semibold tabular-nums">{input.value}</dd>
        {input.note && <dd className="text-xs text-muted-foreground">{input.note}</dd>}
      </CardContent>
    </Card>
  )
  const average = totals.reviews > 0 ? totals.stars / totals.reviews : null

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
          href={(period) => periodHref(path, period, PLAY_DEFAULT)}
          timeZone={data.timeZone}
          periods="stores"
        />
        <p className="text-sm text-muted-foreground">{t('compared', { period: words.previous })}</p>
      </div>

      <section aria-labelledby="play-funnel" className="flex flex-col gap-3">
        <h2 id="play-funnel" className="inline-flex items-center gap-1 font-semibold">
          {t('funnel')}
          <InfoTip label={t('funnelInfoLabel')} title={t('funnel')}>
            {t('funnelInfo')}
          </InfoTip>
        </h2>
        <ol className="grid gap-3 md:grid-cols-[1fr_auto_1fr] md:items-stretch">
          {(
            [
              { id: 'visitors', value: totals.visitors, before: previous.visitors },
              { id: 'acquisitions', value: totals.acquisitions, before: previous.acquisitions },
            ] as const
          ).map((s, i) => (
            <li key={s.id} className="contents">
              <Card className="gap-1 py-4">
                <CardContent className="flex flex-col gap-1 px-4">
                  <span className="text-sm text-muted-foreground">{t(`steps.${s.id}`)}</span>
                  <span className="font-display text-3xl font-semibold tabular-nums">
                    {number.format(s.value)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {change(s.value, s.before) ?? t('noCompare')}
                  </span>
                </CardContent>
              </Card>
              {i === 0 && (
                <div className="flex items-center justify-center gap-1 text-sm text-muted-foreground md:flex-col">
                  <ArrowRightIcon aria-hidden className="size-4 rotate-90 md:rotate-0" />
                  <span>
                    {t('stepRate', { rate: percent(rate(totals.acquisitions, totals.visitors)) })}
                  </span>
                </div>
              )}
            </li>
          ))}
        </ol>
        <p className="text-sm">
          {t('conversion', {
            rate: percent(rate(totals.acquisitions, totals.visitors)),
            before: percent(rate(previous.acquisitions, previous.visitors)),
          })}
        </p>
      </section>

      <section aria-labelledby="play-installs" className="flex flex-col gap-3">
        <h2 id="play-installs" className="inline-flex items-center gap-1 font-semibold">
          {t('installs.title')}
          <InfoTip label={t('installs.infoLabel')} title={t('installs.title')}>
            {t('installs.info')}
          </InfoTip>
        </h2>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {tile({
            id: 'installs',
            label: t('installs.installs'),
            value: number.format(totals.installs),
            note: change(totals.installs, previous.installs),
          })}
          {tile({
            id: 'uninstalls',
            label: t('installs.uninstalls'),
            value: number.format(totals.uninstalls),
            note: change(totals.uninstalls, previous.uninstalls),
          })}
          {tile({
            id: 'active',
            label: t('installs.active'),
            value: active ? number.format(active.value) : '–',
            note: active ? t('onDay', { day: day(active.day) }) : null,
          })}
          {tile({
            id: 'rating',
            label: t('reviews.rating'),
            value: rating ? decimal.format(rating.value) : '–',
            note: rating ? t('onDay', { day: day(rating.day) }) : t('reviews.noRating'),
          })}
        </dl>
      </section>

      <section aria-labelledby="play-stability" className="flex flex-col gap-3">
        <h2 id="play-stability" className="inline-flex items-center gap-1 font-semibold">
          {t('stability.title')}
          <InfoTip label={t('stability.infoLabel')} title={t('stability.title')}>
            {t('stability.info')}
          </InfoTip>
        </h2>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {tile({
            id: 'crashRate',
            label: t('stability.crashRate'),
            value: share(crashRate),
            note: hasVitals
              ? crashBefore !== null
                ? t('stability.before', { rate: share(crashBefore) })
                : null
              : t('stability.noVitals'),
          })}
          {tile({
            id: 'anrRate',
            label: t('stability.anrRate'),
            value: share(anrRate),
            note: hasVitals
              ? anrBefore !== null
                ? t('stability.before', { rate: share(anrBefore) })
                : null
              : t('stability.noVitals'),
          })}
          {tile({
            id: 'crashes',
            label: t('stability.crashes'),
            value: number.format(totals.crashes),
            note: change(totals.crashes, previous.crashes),
          })}
          {tile({
            id: 'anrs',
            label: t('stability.anrs'),
            value: number.format(totals.anrs),
            note: change(totals.anrs, previous.anrs),
          })}
        </dl>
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
                  <TableHead className="text-right">{t('installs.installs')}</TableHead>
                  <TableHead className="text-right">{t('installs.uninstalls')}</TableHead>
                  <TableHead className="text-right">{t('versions.active')}</TableHead>
                  <TableHead className="text-right">{t('stability.crashRate')}</TableHead>
                  <TableHead className="text-right">{t('stability.anrRate')}</TableHead>
                  <TableHead className="text-right">{t('stability.crashes')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.versions.map((v) => (
                  <TableRow key={v.version}>
                    <TableCell className="font-mono text-sm">{v.version}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.installs)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.uninstalls)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.activeDevices)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{share(v.crashRate)}</TableCell>
                    <TableCell className="text-right tabular-nums">{share(v.anrRate)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.crashes)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <h2 className="text-base font-semibold">{t('reviews.title')}</h2>
            <p className="text-sm text-muted-foreground">
              {t('reviews.summary', {
                count: totals.reviews,
                average: average === null ? '–' : decimal.format(average),
              })}
            </p>
          </CardHeader>
          <CardContent>
            {data.reviews.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('reviews.empty')}</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {data.reviews.slice(0, 10).map((r) => (
                  <li
                    key={`${r.appId}-${r.at}-${r.text.slice(0, 20)}`}
                    className="flex flex-col gap-1 py-3"
                  >
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      <span
                        className="inline-flex items-center gap-0.5"
                        role="img"
                        aria-label={t('reviews.stars', { stars: r.stars })}
                      >
                        {[1, 2, 3, 4, 5].map((n) => (
                          <StarIcon
                            key={n}
                            aria-hidden
                            className={
                              n <= r.stars
                                ? 'size-3.5 fill-current text-brand'
                                : 'size-3.5 text-muted-foreground'
                            }
                          />
                        ))}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {[
                          r.at ? day(r.at.slice(0, 10)) : '',
                          r.version && t('reviews.version', { version: r.version }),
                          r.language,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    {r.title && <span className="text-sm font-medium">{r.title}</span>}
                    <span className="text-sm wrap-anywhere">{r.text || t('reviews.noText')}</span>
                    {r.reply && (
                      <span className="text-xs text-muted-foreground wrap-anywhere">
                        {t('reviews.reply', { text: r.reply })}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <h2 className="text-base font-semibold">{t('issues.title')}</h2>
          </CardHeader>
          <CardContent>
            {data.issues.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {hasVitals ? t('issues.empty') : t('stability.noVitals')}
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {data.issues.map((i) => (
                  <li key={`${i.appId}-${i.link}-${i.cause}`} className="flex flex-col gap-1 py-3">
                    <span className="text-sm font-medium wrap-anywhere">
                      {i.type === 'ANR' ? t('issues.anr') : t('issues.crash')}:{' '}
                      {i.cause || t('unknown')}
                    </span>
                    {i.location && (
                      <span className="font-mono text-xs text-muted-foreground wrap-anywhere">
                        {i.location}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {t('issues.counts', {
                        reports: number.format(i.errorReports),
                        users: number.format(i.users),
                      })}
                      {i.lastVersion &&
                        ` · ${t('issues.versions', { first: i.firstVersion, last: i.lastVersion })}`}
                    </span>
                    {i.link.startsWith('https://') && (
                      <a
                        href={i.link}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-brand underline-offset-4 hover:underline"
                      >
                        {t('issues.open')}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">{t('privacy')}</p>
    </div>
  )
}
