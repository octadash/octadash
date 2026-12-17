'use client'

import type { TvSlot } from '@octadash/db'
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleIcon,
  DiamondIcon,
  MaximizeIcon,
  MinimizeIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
  UserIcon,
  Volume2Icon,
  WrenchIcon,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useFormatter, useLocale, useTranslations } from 'next-intl'
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MetricSeriesChart } from '@/components/metric-series-chart'
import { Button } from '@/components/ui/button'
import { duration } from '@/lib/duration'
import { formatMoney } from '@/lib/money'
import { TV_MONEY, TV_PAGE_MS, type TvMetric, type TvSettings, tvPages } from '@/lib/tv'
import { cn } from '@/lib/utils'
import type { TvChart, TvData, TvPayment, TvTile, TvTotals } from '@/server/tv'

/** Numbers that do not raise an event (visitors) are fetched again this often. */
const REFRESH_MS = 30_000
const BURST_MS = 500
/** In full screen, the buttons and the pointer hide after this long without a move. */
const IDLE_MS = 4000
/** A payment this recent is marked as new. */
const FRESH_MS = 10 * 60_000

/** A short two-tone sound for a new emergency, made in the browser: no file to load. */
function beep(context: AudioContext) {
  for (const [i, freq] of [880, 660].entries()) {
    const osc = context.createOscillator()
    const gain = context.createGain()
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.2, context.currentTime + i * 0.25)
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + i * 0.25 + 0.22)
    osc.connect(gain).connect(context.destination)
    osc.start(context.currentTime + i * 0.25)
    osc.stop(context.currentTime + i * 0.25 + 0.25)
  }
}

/** A rising three-note chime for a payment that came in. */
function chime(context: AudioContext) {
  for (const [i, freq] of [660, 880, 1320].entries()) {
    const osc = context.createOscillator()
    const gain = context.createGain()
    osc.type = 'triangle'
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.15, context.currentTime + i * 0.12)
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + i * 0.12 + 0.4)
    osc.connect(gain).connect(context.destination)
    osc.start(context.currentTime + i * 0.12)
    osc.stop(context.currentTime + i * 0.12 + 0.4)
  }
}

/** The browser's full screen for the whole page, and whether it is on. */
function useFullscreen() {
  const [on, setOn] = useState(false)
  const [able, setAble] = useState(false)
  useEffect(() => {
    setAble(Boolean(document.fullscreenEnabled))
    const sync = () => setOn(Boolean(document.fullscreenElement))
    sync()
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  const toggle = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void document.documentElement.requestFullscreen().catch(() => {})
  }, [])
  // "F" toggles it too, as in video players. Not while typing anywhere.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'f' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      toggle()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [toggle])
  return { on, able, toggle }
}

/** True after a while without the pointer or keyboard: the TV is just being watched. */
function useIdle(active: boolean) {
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    if (!active) {
      setIdle(false)
      return
    }
    let timer = setTimeout(() => setIdle(true), IDLE_MS)
    const wake = () => {
      setIdle(false)
      clearTimeout(timer)
      timer = setTimeout(() => setIdle(true), IDLE_MS)
    }
    for (const name of ['pointermove', 'pointerdown', 'keydown'] as const)
      window.addEventListener(name, wake)
    return () => {
      clearTimeout(timer)
      for (const name of ['pointermove', 'pointerdown', 'keydown'] as const)
        window.removeEventListener(name, wake)
    }
  }, [active])
  return idle
}

function useClock(serverNow: number) {
  const offset = useRef(serverNow - Date.now())
  useEffect(() => {
    offset.current = serverNow - Date.now()
  }, [serverNow])
  const [now, setNow] = useState(serverNow)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + offset.current), 5000)
    return () => clearInterval(id)
  }, [])
  return Math.max(now, serverNow)
}

/** Live: reloads on any change of incidents or monitors, and every 30 s for visitors. */
function useLive(liveUrl: string) {
  const router = useRouter()
  useEffect(() => {
    if (!liveUrl) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      clearTimeout(timer)
      timer = setTimeout(() => router.refresh(), BURST_MS)
    }
    const every = setInterval(() => router.refresh(), REFRESH_MS)
    let source: EventSource | undefined
    if (typeof EventSource !== 'undefined') {
      source = new EventSource(liveUrl)
      for (const topic of ['incidents', 'monitors']) source.addEventListener(topic, refresh)
    }
    return () => {
      clearTimeout(timer)
      clearInterval(every)
      source?.close()
    }
  }, [liveUrl, router])
}

function Sparkline({ values, alarm }: { values: number[]; alarm: boolean }) {
  const max = Math.max(...values, 1)
  const points = values
    .map((v, i) => `${(i / Math.max(values.length - 1, 1)) * 100},${28 - (v / max) * 24}`)
    .join(' ')
  return (
    <svg
      aria-hidden
      viewBox="0 0 100 30"
      preserveAspectRatio="none"
      className="mt-auto max-h-28 min-h-0 w-full flex-1 basis-7 overflow-visible"
    >
      <polyline
        points={points}
        fill="none"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        className={alarm ? 'stroke-error' : 'stroke-brand'}
      />
    </svg>
  )
}

function Checks({ checks, label }: { checks: TvSlot[] | null; label: string }) {
  if (!checks) return <div className="h-5 shrink-0" />
  return (
    <div role="img" aria-label={label} className="flex h-5 shrink-0 gap-[2px]">
      {checks.map((c, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: one slot per 5 minutes, fixed order
          key={i}
          className={cn(
            'flex-1 rounded-[1px]',
            c === 'up' ? 'bg-ok' : c === 'down' ? 'bg-error' : 'bg-muted',
          )}
        />
      ))}
    </div>
  )
}

export function TvScreen({
  data,
  settings,
  liveUrl,
  stopped,
}: {
  data: TvData | null
  settings: TvSettings
  liveUrl: string
  /** The private link was stopped: the TV goes blank. */
  stopped?: boolean
}) {
  const t = useTranslations('tv')
  const format = useFormatter()
  const locale = useLocale()
  useLive(liveUrl)
  const now = useClock(data?.serverNow ?? Date.now())
  const fullscreen = useFullscreen()
  const idle = useIdle(fullscreen.on)
  const [page, setPage] = useState(0)
  const pages = useMemo(
    () => (data ? tvPages(data.tiles, settings.perPage) : [[]]),
    [data, settings.perPage],
  )
  useEffect(() => {
    if (pages.length < 2) return
    const id = setInterval(() => setPage((p) => (p + 1) % pages.length), TV_PAGE_MS)
    return () => clearInterval(id)
  }, [pages.length])
  const current = pages[page % pages.length] ?? []

  // Sound: the browser needs one click before it plays anything.
  const audio = useRef<AudioContext | null>(null)
  const [soundOn, setSoundOn] = useState(false)
  const seen = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!data) return
    const ids = new Set(data.emergencies.map((e) => e.id))
    const before = seen.current
    seen.current = ids
    if (!before || !soundOn || !audio.current) return
    if ([...ids].some((id) => !before.has(id))) beep(audio.current)
  }, [data, soundOn])

  // New payments: announced to screen readers, and a chime when sound is on.
  const paid = useRef<Set<string> | null>(null)
  const [announce, setAnnounce] = useState('')
  useEffect(() => {
    if (!data?.payments) return
    const keys = new Set(data.payments.map((p) => `${p.key}:${p.status}`))
    const before = paid.current
    paid.current = keys
    if (!before) return
    const added = data.payments.filter((p) => !before.has(`${p.key}:${p.status}`))
    if (added.length === 0) return
    setAnnounce(
      t('money.new', {
        count: added.length,
        list: added
          .map((p) => `${p.product} ${formatMoney(p.amount, p.currency, locale)}`)
          .join(', '),
      }),
    )
    if (soundOn && audio.current && added.some((p) => p.status === 'paid')) chime(audio.current)
  }, [data, soundOn, t, locale])

  if (stopped || !data) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background p-8 text-center">
        <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
        <p className="max-w-lg text-xl text-muted-foreground">
          {stopped ? t('stopped') : t('missing')}
        </p>
      </main>
    )
  }

  const clock = format.dateTime(now, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: data.timeZone,
  })
  const isDown = (tile: TvTile) => Boolean(tile.emergency) || tile.status === 'down'
  const down = data.tiles.filter(isDown).length
  const signals = data.tiles.filter((tile) => !isDown(tile) && tile.signal).length
  const up = data.tiles.filter(
    (tile) => !isDown(tile) && !tile.signal && tile.status === 'up',
  ).length
  const value = (metric: TvMetric, v: number | null | undefined) =>
    v === null || v === undefined
      ? '—'
      : metric === 'responseMs'
        ? t('ms', { value: v })
        : TV_MONEY.includes(metric)
          ? formatMoney(v, data.currency, locale)
          : format.number(v)
  const em = data.emergencies
  const hidden = fullscreen.on && idle

  return (
    <main
      className={cn(
        // On a wide screen everything fits the screen at once: nothing to scroll on a TV.
        'flex min-h-dvh flex-col bg-background text-lg text-foreground xl:h-dvh xl:overflow-hidden',
        hidden && 'cursor-none',
      )}
    >
      <div aria-live="assertive" className="sr-only">
        {em.length > 0
          ? t('strip.title', { count: em.length, names: em.map((e) => e.product).join(', ') })
          : ''}
      </div>
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>
      {em.length > 0 && (
        <section
          aria-label={t('strip.label')}
          className="flex flex-wrap items-center gap-x-6 gap-y-3 bg-[#FF6B3D] px-8 py-5 text-[#1a0d06]"
        >
          <TriangleAlertIcon aria-hidden className="size-9 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col">
            <p className="font-display text-3xl font-semibold">
              {em.length === 1
                ? em[0]?.title
                : t('strip.title', {
                    count: em.length,
                    names: format.list(
                      em.slice(0, 3).map((e) => e.product),
                      { type: 'conjunction' },
                    ),
                  })}
            </p>
            <p className="text-lg">
              {em
                .slice(0, 3)
                .map((e) => `${e.product}: ${e.detail} · ${duration(locale, now - e.startedAt)}`)
                .join(' · ')}
            </p>
          </div>
          <ul className="flex flex-wrap gap-2">
            {em.slice(0, 4).map((e) => (
              <li
                key={e.id}
                className={cn(
                  'flex items-center gap-2 rounded-lg px-3 py-1.5 text-base font-semibold',
                  e.taker ? 'bg-[#1a0d06]/15' : 'border-2 border-[#1a0d06]',
                )}
              >
                {e.taker ? (
                  <>
                    <UserIcon aria-hidden className="size-4" />
                    {t('strip.taker', {
                      name: e.taker.name,
                      product: e.product,
                      time: duration(locale, now - e.taker.at),
                    })}
                  </>
                ) : (
                  t('strip.nobody', { product: e.product })
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <header className="flex flex-wrap items-center gap-x-6 gap-y-2 px-8 pt-5 pb-4">
        <h1 className="font-display text-3xl font-semibold">{data.title ?? t('all')}</h1>
        <p className="flex flex-wrap items-center gap-4 text-xl font-semibold">
          {down > 0 && (
            <span className="flex items-center gap-1.5 text-error">
              <TriangleAlertIcon aria-hidden className="size-5" />
              {t('down', { count: down })}
            </span>
          )}
          {up > 0 && (
            <span className="flex items-center gap-1.5 text-ok">
              <CircleIcon aria-hidden className="size-3.5 fill-current" />
              {down === 0 && signals === 0 && up === data.tiles.length
                ? t('allUp', { count: up })
                : t('up', { count: up })}
            </span>
          )}
          {signals > 0 && (
            <span className="flex items-center gap-1.5 text-warn">
              <DiamondIcon aria-hidden className="size-4 fill-current" />
              {t('signals', { count: signals })}
            </span>
          )}
        </p>
        <div className="ml-auto flex flex-wrap items-center gap-x-6 gap-y-2">
          <div
            className={cn(
              'flex items-center gap-2 transition-opacity duration-500 focus-within:opacity-100',
              hidden && 'opacity-0',
            )}
          >
            {settings.sound && !soundOn && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  audio.current = new AudioContext()
                  setSoundOn(true)
                }}
              >
                <Volume2Icon aria-hidden />
                {t('allowSound')}
              </Button>
            )}
            {fullscreen.able && (
              <Button variant="outline" size="sm" aria-keyshortcuts="f" onClick={fullscreen.toggle}>
                {fullscreen.on ? <MinimizeIcon aria-hidden /> : <MaximizeIcon aria-hidden />}
                {fullscreen.on ? t('exitFullscreen') : t('fullscreen')}
              </Button>
            )}
          </div>
          {pages.length > 1 && (
            <span className="text-base text-muted-foreground tabular-nums">
              {t('page', { page: (page % pages.length) + 1, pages: pages.length })}
            </span>
          )}
          <span className="flex items-center gap-2 text-muted-foreground">
            <CircleIcon aria-hidden className="size-3 fill-current" />
            {t('online', { count: data.online })}
          </span>
          <time className="font-display text-4xl font-semibold tabular-nums">{clock}</time>
        </div>
      </header>

      <Totals totals={data.totals} />
      {data.charts.length > 0 && <TvCharts charts={data.charts} timeZone={data.timeZone} />}

      <div className="flex min-h-0 flex-1 flex-col gap-4 px-8 pb-6 xl:flex-row">
        {data.tiles.length === 0 ? (
          <p className="flex-1 text-xl text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul
            // Every page has the rows of the fullest page, so a tile keeps its
            // size from page to page and no row sits empty.
            style={
              {
                '--rows3': Math.ceil(Math.max(...pages.map((p) => p.length), 1) / 3),
                '--rows4': Math.ceil(Math.max(...pages.map((p) => p.length), 1) / 4),
              } as CSSProperties
            }
            className={cn(
              'grid min-w-0 flex-1 auto-rows-fr gap-4 xl:grid-rows-[repeat(var(--rows3),minmax(0,1fr))]',
              settings.perPage === 12
                ? 'grid-cols-1 md:grid-cols-3 2xl:grid-cols-4 2xl:grid-rows-[repeat(var(--rows4),minmax(0,1fr))]'
                : 'grid-cols-1 md:grid-cols-3',
            )}
          >
            {current.map((tile) => (
              <Tile
                key={tile.id}
                tile={tile}
                metrics={settings.metrics}
                now={now}
                value={value}
                timeZone={data.timeZone}
              />
            ))}
          </ul>
        )}

        <aside className="flex shrink-0 flex-col gap-4 xl:w-[400px]">
          {data.payments && (
            <Payments payments={data.payments} now={now} timeZone={data.timeZone} />
          )}
          <section
            aria-labelledby="tv-happened"
            className="flex min-h-0 flex-1 flex-col gap-2 rounded-2xl border border-border bg-card p-5"
          >
            <h2 id="tv-happened" className="font-display text-xl font-semibold">
              {t('happened')}
            </h2>
            {data.happened.length === 0 ? (
              <p className="text-base text-muted-foreground">{t('nothingHappened')}</p>
            ) : (
              <ol className="flex flex-col gap-1.5 overflow-hidden text-base">
                {data.happened.slice(0, 6).map((h) => (
                  <li key={`${h.kind}-${h.incident}-${h.at}`} className="flex gap-3">
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {format.dateTime(h.at, {
                        hour: '2-digit',
                        minute: '2-digit',
                        timeZone: data.timeZone,
                      })}
                    </span>
                    <span className="min-w-0 truncate">
                      {t(`event.${h.kind}`, {
                        product: h.product,
                        person: h.person ?? '',
                        name: h.name ?? '',
                      })}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {!data.complete && <p className="mt-auto text-base text-warn">{t('incomplete')}</p>}
          </section>
        </aside>
      </div>
    </main>
  )
}

/**
 * The day so far for everything on the screen: money first, then costs,
 * sign-ups, errors and visitors. Each says what it is compared to. An area no
 * product on the screen uses is left out.
 */
/** Saved charts asked on the TV: a band of cards under the totals, nothing to press. */
function TvCharts({ charts, timeZone }: { charts: TvChart[]; timeZone: string }) {
  const t = useTranslations('charts')
  const locale = useLocale()
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  return (
    <ul className="grid gap-4 px-8 pb-4 md:grid-cols-2 xl:grid-cols-4">
      {charts.map((chart) => {
        const measure =
          chart.measure === 'sum' && chart.property
            ? t('sumOf', { property: chart.property })
            : t(`measures.${chart.measure}`)
        return (
          <li key={chart.id} className="flex flex-col gap-2 rounded-xl border bg-card p-4">
            <div className="flex flex-col">
              <span className="text-lg font-semibold">{chart.name}</span>
              <span className="text-sm text-muted-foreground">
                {chart.product} · {measure} · {t(`periods.${chart.period}`)}
              </span>
            </div>
            {chart.display === 'number' ? (
              <span className="font-display text-5xl font-semibold tabular-nums">
                {chart.total === null
                  ? '—'
                  : `${number.format(chart.total)}${chart.unit && chart.unit !== '1' ? ` ${chart.unit}` : ''}`}
              </span>
            ) : (
              <MetricSeriesChart
                lines={chart.lines.map((l) => ({
                  label: l.other
                    ? t('other')
                    : l.value === null
                      ? t('missing')
                      : l.value || t('empty'),
                  points: l.points,
                }))}
                unit={chart.unit}
                locale={locale}
                timeZone={timeZone}
                long={chart.long}
                kind={chart.display === 'bar' ? 'bar' : 'line'}
                stacked={chart.stacked}
                compact
                labels={{
                  asChart: t('asChart'),
                  asTable: t('asTable'),
                  time: t('time'),
                  title: chart.name,
                }}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

function Totals({ totals }: { totals: TvTotals }) {
  const t = useTranslations('tv.totals')
  const format = useFormatter()
  const locale = useLocale()
  const money = (minor: number, currency: string) => formatMoney(minor, currency, locale)
  const items: { key: string; label: string; value: string; lines: string[]; bad?: boolean }[] = []
  if (totals.money) {
    const m = totals.money
    items.push({
      key: 'revenue',
      label: t('revenue'),
      value: money(m.revenue, m.currency),
      lines: [
        t('yesterday', { value: money(m.previous, m.currency) }),
        ...(m.mrr !== null ? [t('mrr', { value: money(m.mrr, m.currency) })] : []),
      ],
    })
  }
  if (totals.costs) {
    const c = totals.costs
    items.push({
      key: 'cost',
      label: t('cost'),
      value: money(c.spend, c.currency),
      lines: [
        t('month', { value: money(c.month, c.currency) }),
        t('forecast', { value: money(c.forecast, c.currency) }),
      ],
    })
  }
  if (totals.signups) {
    items.push({
      key: 'signups',
      label: t('signups'),
      value: format.number(totals.signups.count),
      lines: [t('yesterday', { value: format.number(totals.signups.previous) })],
    })
  }
  if (totals.errors) {
    items.push({
      key: 'errors',
      label: t('errors'),
      value: format.number(totals.errors.events),
      lines: [
        t('newIssues', { count: totals.errors.newIssues }),
        t('yesterday', { value: format.number(totals.errors.previous) }),
      ],
      bad: totals.errors.newIssues > 0,
    })
  }
  if (totals.visitors) {
    items.push({
      key: 'visitors',
      label: t('visitors'),
      value: format.number(totals.visitors.count),
      lines: [t('yesterday', { value: format.number(totals.visitors.previous) })],
    })
  }
  if (items.length === 0) return null
  return (
    <section aria-label={t('label')} className="px-8 pb-4">
      <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        {items.map((item) => (
          <div
            key={item.key}
            className="flex min-w-0 flex-col rounded-2xl border border-border bg-card px-5 py-4"
          >
            <dt className="text-base font-medium text-muted-foreground">{item.label}</dt>
            <dd className="flex min-w-0 flex-col">
              <span className="truncate font-display text-[40px] leading-tight font-semibold tabular-nums">
                {item.value}
              </span>
              {item.lines.map((line, i) => (
                <span
                  key={line}
                  className={cn(
                    'truncate text-base text-muted-foreground',
                    i === 0 && item.bad && 'font-semibold text-error',
                  )}
                >
                  {line}
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** Shape and word for each status: never the color alone. */
const PAYMENT: Record<string, { icon: typeof CircleIcon; className: string; sign: string }> = {
  paid: { icon: CircleCheckIcon, className: 'text-ok', sign: '+' },
  failed: { icon: TriangleAlertIcon, className: 'text-error', sign: '' },
  refunded: { icon: RotateCcwIcon, className: 'text-warn', sign: '−' },
  pending: { icon: CircleDashedIcon, className: 'text-muted-foreground', sign: '' },
  overdue: { icon: CircleDashedIcon, className: 'text-warn', sign: '' },
  canceled: { icon: CircleIcon, className: 'text-muted-foreground', sign: '' },
}

/** Money coming in and going out: the newest payments, new ones marked. */
function Payments({
  payments,
  now,
  timeZone,
}: {
  payments: TvPayment[]
  now: number
  timeZone: string
}) {
  const t = useTranslations('tv.money')
  const ts = useTranslations('moneyArea.status')
  const format = useFormatter()
  const locale = useLocale()
  const day = (at: number) =>
    format.dateTime(at, { year: 'numeric', month: 'numeric', day: 'numeric', timeZone })
  const today = day(now)
  return (
    <section
      aria-labelledby="tv-money"
      className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-5"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="tv-money" className="font-display text-xl font-semibold">
          {t('title')}
        </h2>
        <span className="text-sm text-muted-foreground">{t('body')}</span>
      </div>
      {payments.length === 0 ? (
        <p className="text-base text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {payments.slice(0, 6).map((p) => {
            const look = PAYMENT[p.status] ?? PAYMENT.pending
            const Icon = look?.icon ?? CircleIcon
            const fresh = now - p.at < FRESH_MS
            return (
              <li
                key={`${p.key}:${p.status}`}
                className={cn(
                  'flex items-center gap-3 py-2 text-base',
                  fresh && p.status === 'paid' && '-mx-2 rounded-lg bg-ok/10 px-2',
                )}
              >
                <span className="w-14 shrink-0 text-muted-foreground tabular-nums">
                  {day(p.at) === today
                    ? format.dateTime(p.at, { hour: '2-digit', minute: '2-digit', timeZone })
                    : format.dateTime(p.at, { day: '2-digit', month: '2-digit', timeZone })}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{p.product}</span>
                  <span className={cn('flex items-center gap-1 text-sm', look?.className)}>
                    <Icon aria-hidden className="size-3.5" />
                    <span className="text-muted-foreground">
                      {ts.has(p.status) ? ts(p.status) : p.status}
                      {fresh && p.status === 'paid' ? ` · ${t('justNow')}` : ''}
                    </span>
                  </span>
                </span>
                <span
                  className={cn(
                    'font-display text-2xl font-semibold tabular-nums',
                    p.status === 'paid' ? 'text-ok' : 'text-muted-foreground',
                    p.status === 'failed' && 'line-through',
                  )}
                >
                  {look?.sign}
                  {formatMoney(p.amount, p.currency, locale)}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function Tile({
  tile,
  metrics,
  now,
  value,
  timeZone,
}: {
  tile: TvTile
  metrics: TvMetric[]
  now: number
  value: (metric: TvMetric, v: number | null | undefined) => string
  timeZone: string
}) {
  const t = useTranslations('tv')
  const locale = useLocale()
  const e = tile.emergency
  const checks = tile.activity?.checks ?? null
  const downs = checks?.filter((c) => c === 'down').length ?? 0
  const ups = checks?.filter((c) => c === 'up').length ?? 0
  const status = e
    ? { icon: TriangleAlertIcon, word: t('state.down'), className: 'text-error' }
    : tile.signal
      ? { icon: DiamondIcon, word: t('state.signal'), className: 'text-warn' }
      : tile.status === 'up'
        ? { icon: CircleIcon, word: t('state.up'), className: 'text-ok' }
        : tile.status === 'down'
          ? { icon: TriangleAlertIcon, word: t('state.down'), className: 'text-error' }
          : tile.status === 'unknown'
            ? { icon: CircleDashedIcon, word: t('state.waiting'), className: 'text-warn' }
            : { icon: CircleDashedIcon, word: t('state.none'), className: 'text-muted-foreground' }
  const Icon = status.icon
  const shown = metrics.filter((m) => m in tile.values)
  const first = shown[0]
  const numbers: { label: string; value: string; alarm?: boolean; text?: boolean }[] = e
    ? [
        { label: t('downFor'), value: duration(locale, now - e.startedAt), alarm: true },
        { label: t('lastCheck'), value: e.detail.split(': ').at(-1) ?? '', text: true },
        ...(first
          ? [{ label: t(`metric.${first}`), value: value(first, tile.values[first]) }]
          : []),
      ]
    : shown.map((m) => ({ label: t(`metric.${m}`), value: value(m, tile.values[m]) }))

  return (
    <li
      className={cn(
        // On a wide screen the tile is a size container: a short tile (many
        // products, four numbers, an emergency strip) uses smaller numbers.
        'flex min-h-0 flex-col gap-2 overflow-hidden rounded-2xl border bg-card px-5 py-4 xl:[container-type:size]',
        e
          ? 'border-2 border-error bg-error/10'
          : tile.signal
            ? 'border-2 border-warn'
            : 'border-border',
      )}
    >
      <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="min-w-0 max-w-full truncate font-display text-2xl font-semibold">
          {tile.name}
        </h2>
        <span className={cn('flex items-center gap-1.5 text-lg font-semibold', status.className)}>
          <Icon aria-hidden className={cn('size-4', !e && !tile.signal && 'fill-current')} />
          {status.word}
        </span>
      </div>
      {e && (
        <p className="-mt-1.5 text-base text-muted-foreground">
          {e.taker
            ? t('onIt', { name: e.taker.name, time: duration(locale, now - e.taker.at) })
            : t('nobodyOnIt')}
        </p>
      )}
      {!e && tile.signal && (
        <p className="-mt-1.5 text-base text-muted-foreground">{tile.signal.detail}</p>
      )}
      {tile.maintenance && (
        <p className="-mt-1.5 flex items-center gap-1.5 text-base text-muted-foreground">
          <WrenchIcon aria-hidden className="size-4 shrink-0" />
          {t(tile.maintenance.now ? 'maintenanceUntil' : 'maintenanceAt', {
            time: new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone }).format(
              tile.maintenance.at,
            ),
          })}
        </p>
      )}
      <Checks checks={checks} label={t('checksLabel', { ups, downs })} />
      <dl className="flex shrink-0 flex-col">
        {numbers.map((n) => (
          <div key={n.label} className="flex min-w-0 items-baseline justify-between gap-3">
            <dt className="shrink-0 text-base text-muted-foreground [@container(max-height:250px)]:text-sm">
              {n.label}
            </dt>
            <dd
              className={cn(
                'min-w-0 truncate text-right font-display leading-snug font-semibold tabular-nums',
                n.text
                  ? 'text-xl [@container(max-height:250px)]:text-lg'
                  : 'text-[26px] [@container(max-height:250px)]:text-[21px]',
                n.alarm && 'text-error',
              )}
            >
              {n.value}
            </dd>
          </div>
        ))}
      </dl>
      {tile.activity && <Sparkline values={tile.activity.spark} alarm={Boolean(e)} />}
    </li>
  )
}
