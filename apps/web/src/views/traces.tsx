import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { CopyField } from '@/components/copy-field'
import { InfoTip } from '@/components/info-tip'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { PeriodChoice } from '@/lib/period'
import { formatDuration, type TracesState, traceFormEntries, tracesHref } from '@/lib/traces'
import { services } from '@/server/context'
import { loadTraces } from '@/server/traces'
import { LogsTabs } from './logs-tabs'
import { PeriodNav, periodWords } from './period-nav'

/** The address of one trace, with when it happened so the read stays narrow. */
/** A call whose p95 reaches this is marked slow. */
const SLOW_CALL_MS = 1000

export function traceHref(slug: string, traceId: string, at?: string) {
  return `/p/${slug}/logs/traces/${traceId}${at ? `?at=${encodeURIComponent(at)}` : ''}`
}

/**
 * Traces of one product: its endpoints and how slow they are (the one taking
 * the most time in all first), and the slowest or newest requests, each
 * opening its waterfall with the log lines and errors of the same request.
 */
export async function TracesView({
  orgId,
  product,
  choice,
  state,
}: {
  orgId: string
  product: { id: string; name: string; slug: string }
  choice: PeriodChoice
  state: TracesState
}) {
  const { env } = services()
  const [data, t, locale, format] = await Promise.all([
    loadTraces(orgId, product.id, choice, state),
    getTranslations('tracesArea'),
    getLocale(),
    getFormatter(),
  ])
  const path = `/p/${product.slug}/logs/traces`
  const words = await periodWords(data.period, data.timeZone)
  const number = new Intl.NumberFormat(locale)
  const duration = (ms: number) => formatDuration(ms, locale)
  // Requests a minute over the period, to the time it covers so far.
  const minutes = Math.max(
    1,
    (Math.min(data.period.to.getTime(), Date.now()) - data.period.from.getTime()) / 60_000,
  )
  const perMinute = (count: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: count / minutes < 10 ? 2 : 0 }).format(
      count / minutes,
    )
  const endpoint = `${env.OCTADASH_INGEST_URL.replace(/\/$/, '')}/otlp/v1/traces`
  const picked = state.service !== null && state.name !== null
  const filtered = picked || state.min !== null || state.errors

  const header = (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">
          {t('intro', { name: product.name })}{' '}
          {t('kept', { days: env.OCTADASH_TRACE_RETENTION_DAYS })}
        </p>
        <LogsTabs slug={product.slug} current="traces" />
      </div>
      <PeriodNav
        choice={choice}
        href={(period) => tracesHref(path, choice, state, { period })}
        timeZone={data.timeZone}
        keptDays={env.OCTADASH_TRACE_RETENTION_DAYS}
      />
    </div>
  )

  if (data.endpoints.length === 0 && !filtered) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="font-display text-lg font-semibold">
                {data.anySpan ? t('emptyPeriod.title') : t('empty.title')}
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {data.anySpan ? (
              <p className="text-sm text-muted-foreground">
                {t('emptyPeriod.body', { period: words.in })}
                {data.healthChecks > 0 && (
                  <>
                    {' '}
                    <Link
                      href={tracesHref(path, choice, state, { health: true })}
                      className="text-brand underline underline-offset-4"
                    >
                      {t('health.show', { count: data.healthChecks })}
                    </Link>
                  </>
                )}
              </p>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{t('empty.body')}</p>
                <CopyField
                  value={endpoint}
                  label={t('empty.endpoint')}
                  copyLabel={t('copy')}
                  copiedLabel={t('copied')}
                />
                <p className="text-sm text-muted-foreground">{t('empty.key')}</p>
                <p className="text-sm text-muted-foreground">{t('empty.sentry')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/p/${product.slug}/logs/setup`}>{t('empty.setUp')}</Link>
                  </Button>
                  <Button asChild variant="ghost" size="sm">
                    <a href="https://docs.octadash.com/send-data/logs#traces">{t('empty.docs')}</a>
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  const healthLine =
    state.health || data.healthChecks > 0 ? (
      <p className="text-xs text-muted-foreground">
        {state.health ? (
          <Link
            href={tracesHref(path, choice, state, { health: false })}
            className="text-brand underline underline-offset-4"
          >
            {t('health.hide')}
          </Link>
        ) : (
          <>
            {t('health.hidden', { count: data.healthChecks })}{' '}
            <Link
              href={tracesHref(path, choice, state, { health: true })}
              className="text-brand underline underline-offset-4"
            >
              {t('health.showShort')}
            </Link>
          </>
        )}
      </p>
    ) : null

  return (
    <div className="flex flex-col gap-6">
      {header}

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
              {t('endpoints.title')}
              <InfoTip label={t('endpoints.infoLabel')} title={t('endpoints.title')}>
                {t('endpoints.info')}
              </InfoTip>
            </h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('endpoints.hint', { period: words.in })}
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {data.endpoints.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('emptyPeriod.body', { period: words.in })}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('endpoints.endpoint')}</TableHead>
                  <TableHead className="text-right">{t('endpoints.requests')}</TableHead>
                  <TableHead className="text-right">{t('endpoints.perMinute')}</TableHead>
                  <TableHead className="text-right">{t('endpoints.failed')}</TableHead>
                  <TableHead className="text-right">
                    <abbr title={t('endpoints.p50Long')} className="no-underline">
                      {t('endpoints.p50')}
                    </abbr>
                  </TableHead>
                  <TableHead className="text-right">
                    <abbr title={t('endpoints.p95Long')} className="no-underline">
                      {t('endpoints.p95')}
                    </abbr>
                  </TableHead>
                  <TableHead className="text-right">
                    <abbr title={t('endpoints.p99Long')} className="no-underline">
                      {t('endpoints.p99')}
                    </abbr>
                  </TableHead>
                  <TableHead className="text-right">{t('endpoints.slowest')}</TableHead>
                  <TableHead className="text-right">{t('endpoints.total')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.endpoints.map((e) => {
                  const current = state.service === e.service && state.name === e.name
                  return (
                    <TableRow
                      key={`${e.service}|${e.name}`}
                      data-state={current ? 'selected' : undefined}
                    >
                      <TableCell className="max-w-[28rem]">
                        <Link
                          href={tracesHref(path, choice, state, {
                            service: e.service,
                            name: e.name,
                          })}
                          aria-current={current ? 'true' : undefined}
                          className="flex min-w-0 flex-col hover:underline"
                        >
                          <span className="truncate font-mono text-xs">{e.name || '–'}</span>
                          <span className="text-xs text-muted-foreground">
                            {e.service || t('noService')}
                          </span>
                        </Link>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {number.format(e.count)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {perMinute(e.count)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {e.errors > 0 ? (
                          <span className="text-destructive">{number.format(e.errors)}</span>
                        ) : (
                          '0'
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{duration(e.p50Ms)}</TableCell>
                      <TableCell className="text-right tabular-nums">{duration(e.p95Ms)}</TableCell>
                      <TableCell className="text-right tabular-nums">{duration(e.p99Ms)}</TableCell>
                      <TableCell className="text-right tabular-nums">{duration(e.maxMs)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {duration(e.totalMs)}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
          {healthLine}
        </CardContent>
      </Card>

      {data.calls.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
                {t('calls.title')}
                <InfoTip label={t('calls.infoLabel')} title={t('calls.title')}>
                  {t('calls.info')}
                </InfoTip>
              </h2>
            </CardTitle>
            <p className="text-sm text-muted-foreground">{t('calls.hint', { period: words.in })}</p>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('calls.target')}</TableHead>
                  <TableHead className="text-right">{t('calls.count')}</TableHead>
                  <TableHead className="text-right">{t('endpoints.failed')}</TableHead>
                  <TableHead className="text-right">
                    <abbr title={t('endpoints.p50Long')} className="no-underline">
                      {t('endpoints.p50')}
                    </abbr>
                  </TableHead>
                  <TableHead className="text-right">
                    <abbr title={t('endpoints.p95Long')} className="no-underline">
                      {t('endpoints.p95')}
                    </abbr>
                  </TableHead>
                  <TableHead className="text-right">
                    <abbr title={t('endpoints.p99Long')} className="no-underline">
                      {t('endpoints.p99')}
                    </abbr>
                  </TableHead>
                  <TableHead className="text-right">{t('endpoints.slowest')}</TableHead>
                  <TableHead className="text-right">{t('endpoints.total')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.calls.map((c) => (
                  <TableRow key={`${c.service}|${c.target}`}>
                    <TableCell className="max-w-[28rem]">
                      <span className="flex min-w-0 flex-col">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-mono text-xs">{c.target || '–'}</span>
                          <Badge variant="secondary">{t(`calls.types.${c.type}`)}</Badge>
                          {c.p95Ms >= SLOW_CALL_MS && (
                            <Badge variant="outline" className="border-warn/50 text-warn">
                              {t('calls.slow')}
                            </Badge>
                          )}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">
                          {[c.service || t('noService'), c.example !== c.target ? c.example : '']
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(c.count)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.errors > 0 ? (
                        <span className="text-destructive">{number.format(c.errors)}</span>
                      ) : (
                        '0'
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{duration(c.p50Ms)}</TableCell>
                    <TableCell className="text-right tabular-nums">{duration(c.p95Ms)}</TableCell>
                    <TableCell className="text-right tabular-nums">{duration(c.p99Ms)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.slowestTraceId ? (
                        <Link
                          href={traceHref(product.slug, c.slowestTraceId)}
                          className="text-brand underline-offset-4 hover:underline"
                          aria-label={t('calls.openSlowest', { target: c.target })}
                        >
                          {duration(c.maxMs)}
                        </Link>
                      ) : (
                        duration(c.maxMs)
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{duration(c.totalMs)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Card id="requests" className="scroll-mt-20">
        <CardHeader>
          <CardTitle>
            <h2 className="font-display text-lg font-semibold">
              {state.order === 'newest' ? t('requests.newest') : t('requests.slowest')}
            </h2>
          </CardTitle>
          {picked && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t('requests.of')}</span>
              <Badge variant="secondary" className="max-w-full">
                <span className="truncate font-mono">
                  {state.service ? `${state.service} · ` : ''}
                  {state.name}
                </span>
              </Badge>
              <Link
                href={tracesHref(path, choice, state, { service: null, name: null })}
                className="text-brand underline underline-offset-4"
              >
                {t('requests.every')}
              </Link>
            </p>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form method="get" action={path} className="flex flex-wrap items-end gap-3">
            {traceFormEntries(choice, state).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="trace-order">{t('filter.order')}</Label>
              <NativeSelect id="trace-order" name="order" defaultValue={state.order}>
                <NativeSelectOption value="slowest">{t('filter.slowest')}</NativeSelectOption>
                <NativeSelectOption value="newest">{t('filter.newest')}</NativeSelectOption>
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="trace-min" className="flex items-center gap-1">
                {t('filter.min')}
                <InfoTip label={t('filter.minInfoLabel')} title={t('filter.min')}>
                  {t('filter.minInfo')}
                </InfoTip>
              </Label>
              <Input
                id="trace-min"
                name="min"
                type="number"
                min={1}
                step="any"
                inputMode="decimal"
                placeholder="500"
                defaultValue={state.min ?? ''}
                className="w-28"
              />
            </div>
            <div className="flex items-center gap-2 pb-2">
              <Checkbox id="trace-errors" name="errors" value="1" defaultChecked={state.errors} />
              <Label htmlFor="trace-errors">{t('filter.errors')}</Label>
            </div>
            <Button type="submit" variant="outline" size="sm">
              {t('filter.show')}
            </Button>
          </form>

          {data.traces.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('requests.none')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('requests.when')}</TableHead>
                  <TableHead>{t('requests.request')}</TableHead>
                  <TableHead className="text-right">{t('requests.duration')}</TableHead>
                  <TableHead className="text-right">{t('requests.spans')}</TableHead>
                  <TableHead>{t('requests.status')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.traces.map((trace) => (
                  <TableRow key={trace.traceId}>
                    <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">
                      <time dateTime={trace.start}>
                        {format.dateTime(new Date(trace.start), {
                          dateStyle: 'short',
                          timeStyle: 'medium',
                          timeZone: data.timeZone,
                        })}
                      </time>
                    </TableCell>
                    <TableCell className="max-w-[28rem]">
                      <Link
                        href={traceHref(product.slug, trace.traceId, trace.start)}
                        className="flex min-w-0 flex-col text-brand hover:underline"
                      >
                        <span className="truncate font-mono text-xs">{trace.name || '–'}</span>
                        <span className="text-xs text-muted-foreground">
                          {trace.service || t('noService')}
                          {trace.services > 1 &&
                            ` · ${t('requests.services', { count: trace.services })}`}
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {duration(trace.durationMs)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(trace.spans)}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {trace.httpStatus && (
                          <Badge variant={trace.httpStatus >= 500 ? 'error' : 'outline'}>
                            {trace.httpStatus}
                          </Badge>
                        )}
                        {trace.error ? (
                          <Badge variant="error">{t('requests.failedBadge')}</Badge>
                        ) : trace.errorSpans > 0 ? (
                          <Badge variant="warn">
                            {t('requests.spanErrors', { count: trace.errorSpans })}
                          </Badge>
                        ) : (
                          !trace.httpStatus && <Badge variant="ok">{t('requests.ok')}</Badge>
                        )}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {data.traces.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('requests.limit', { count: data.traces.length })}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
