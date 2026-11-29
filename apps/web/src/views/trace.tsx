import { ChevronRightIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { CopyButton } from '@/components/copy-button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { plainLogText } from '@/lib/logs'
import { formatDuration, waterfall } from '@/lib/traces'
import { cn } from '@/lib/utils'
import type { TraceData } from '@/server/traces'

const MAX_INDENT = 12

/**
 * One trace: a waterfall of its spans (each opens to show its attributes,
 * events and status), then the log lines and the errors that carry the same
 * trace id. Spans of other products of the organization show their product.
 */
export async function TraceView({
  data,
  product,
}: {
  data: TraceData
  /** The product whose Traces the person came from. */
  product: { id: string; name: string; slug: string }
}) {
  const [t, format, locale] = await Promise.all([
    getTranslations('tracesArea'),
    getFormatter(),
    getLocale(),
  ])
  const { trace } = data
  const number = new Intl.NumberFormat(locale)
  const duration = (ms: number) => formatDuration(ms, locale)
  const byId = new Map(data.products.map((p) => [p.id, p]))
  const rows = waterfall(trace.spans)
  const root = rows[0]?.span
  const total = Math.max(trace.durationMs, 0.001)
  const servicesInTrace = [...new Set(trace.spans.map((s) => s.service).filter(Boolean))]
  const errorSpans = trace.spans.filter((s) => s.status === 'error').length
  const when = (iso: string) =>
    format.dateTime(new Date(iso), {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: data.timeZone,
    })
  const base = `/p/${product.slug}/logs/traces`
  const logsHref = `/p/${product.slug}/logs?q=${encodeURIComponent(`trace:${trace.traceId}`)}`
  const ticks = [0, 0.25, 0.5, 0.75, 1]

  return (
    <div className="flex flex-col gap-6">
      <nav aria-label={t('trace.breadcrumb')} className="text-sm">
        <Link href={base} className="text-brand underline underline-offset-4">
          {t('title')}
        </Link>
        <span aria-hidden className="text-muted-foreground">
          {' '}
          / {product.name}
        </span>
      </nav>

      <div className="flex flex-col gap-3">
        <h1 className="font-display text-2xl font-semibold break-words">
          {root?.name || t('trace.untitled')}
        </h1>
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{t('trace.id')}</span>
          <code className="font-mono break-all">{trace.traceId}</code>
          <CopyButton value={trace.traceId} label={t('trace.copyId')} copiedLabel={t('copied')} />
        </p>
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-5">
          <div>
            <dt className="text-xs text-muted-foreground uppercase">{t('trace.duration')}</dt>
            <dd className="tabular-nums">{duration(trace.durationMs)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground uppercase">{t('trace.started')}</dt>
            <dd>{trace.start ? when(trace.start) : '–'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground uppercase">{t('trace.spans')}</dt>
            <dd className="tabular-nums">{number.format(trace.spanCount)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground uppercase">{t('trace.services')}</dt>
            <dd className="break-words">{servicesInTrace.join(', ') || '–'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground uppercase">{t('trace.errors')}</dt>
            <dd
              className={cn(
                'tabular-nums',
                errorSpans + trace.errors.length > 0 && 'text-destructive',
              )}
            >
              {t('trace.errorsValue', { spans: errorSpans, errors: trace.errors.length })}
            </dd>
          </div>
        </dl>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="font-display text-lg font-semibold">{t('trace.waterfall')}</h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">{t('trace.waterfallHint')}</p>
        </CardHeader>
        <CardContent className="flex flex-col gap-1">
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('trace.noSpans')}</p>
          ) : (
            <>
              <div
                aria-hidden
                className="hidden grid-cols-[minmax(14rem,2fr)_3fr] gap-3 pb-1 text-[0.65rem] text-muted-foreground sm:grid"
              >
                <span />
                <span className="relative h-4">
                  {ticks.map((tick) => (
                    <span
                      key={tick}
                      className={cn(
                        'absolute whitespace-nowrap tabular-nums',
                        tick === 1 ? '-translate-x-full' : tick > 0 && '-translate-x-1/2',
                      )}
                      style={{ left: `${tick * 100}%` }}
                    >
                      {duration(total * tick)}
                    </span>
                  ))}
                </span>
              </div>
              <ol className="flex flex-col">
                {rows.map(({ span, depth }) => {
                  const left = Math.min(100, (span.offsetMs / total) * 100)
                  const width = Math.max(0.3, Math.min(100 - left, (span.durationMs / total) * 100))
                  const failed = span.status === 'error'
                  const other = span.projectId !== product.id ? byId.get(span.projectId) : undefined
                  const attributes = Object.entries(span.attributes).sort(([a], [b]) =>
                    a.localeCompare(b),
                  )
                  const resource = Object.entries(span.resource).sort(([a], [b]) =>
                    a.localeCompare(b),
                  )
                  return (
                    <li key={span.spanId} className="border-b border-border last:border-b-0">
                      <details className="group">
                        <summary className="grid cursor-pointer list-none grid-cols-1 gap-1 py-1.5 hover:bg-muted/40 sm:grid-cols-[minmax(14rem,2fr)_3fr] sm:gap-3 [&::-webkit-details-marker]:hidden">
                          <span
                            className="flex min-w-0 items-center gap-1 text-sm"
                            style={{ paddingLeft: `${Math.min(depth, MAX_INDENT) * 0.75}rem` }}
                          >
                            <ChevronRightIcon
                              aria-hidden
                              className="size-3 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                            />
                            <span className="truncate font-mono text-xs">{span.name || '–'}</span>
                            {span.service && (
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {span.service}
                              </span>
                            )}
                            {failed && (
                              <Badge variant="error" className="shrink-0">
                                {t('trace.error')}
                              </Badge>
                            )}
                            <span className="sr-only">
                              {t('trace.spanTiming', {
                                start: duration(span.offsetMs),
                                duration: duration(span.durationMs),
                              })}
                            </span>
                          </span>
                          <span aria-hidden className="relative flex h-5 items-center">
                            <span className="absolute inset-y-2 right-0 left-0 rounded bg-muted" />
                            <span
                              className={cn(
                                'absolute inset-y-1 rounded',
                                failed ? 'bg-destructive' : 'bg-brand',
                              )}
                              style={{ left: `${left}%`, width: `${width}%` }}
                            />
                            <span
                              className={cn(
                                'absolute px-1 text-[0.65rem] whitespace-nowrap tabular-nums',
                                width > 25 && 'font-medium text-white',
                              )}
                              style={
                                width > 25
                                  ? { left: `${left}%` }
                                  : left + width > 80
                                    ? { right: `${100 - left}%` }
                                    : { left: `${left + width}%` }
                              }
                            >
                              {duration(span.durationMs)}
                            </span>
                          </span>
                        </summary>
                        <div className="flex flex-col gap-3 bg-muted/30 px-4 py-3 text-xs">
                          <dl className="grid grid-cols-[minmax(7rem,max-content)_minmax(0,1fr)] gap-x-6 gap-y-1">
                            <dt className="text-muted-foreground">{t('trace.starts')}</dt>
                            <dd className="tabular-nums">
                              {t('trace.startsValue', {
                                offset: duration(span.offsetMs),
                                at: when(span.start),
                              })}
                            </dd>
                            <dt className="text-muted-foreground">{t('trace.takes')}</dt>
                            <dd className="tabular-nums">{duration(span.durationMs)}</dd>
                            <dt className="text-muted-foreground">{t('trace.kind')}</dt>
                            <dd>{t(`kinds.${span.kind}` as 'kinds.internal')}</dd>
                            <dt className="text-muted-foreground">{t('trace.status')}</dt>
                            <dd className={cn(failed && 'text-destructive')}>
                              {t(`statuses.${span.status}` as 'statuses.ok')}
                              {span.statusMessage && ` · ${span.statusMessage}`}
                            </dd>
                            {other && (
                              <>
                                <dt className="text-muted-foreground">{t('trace.product')}</dt>
                                <dd>{other.name}</dd>
                              </>
                            )}
                            {span.scope && (
                              <>
                                <dt className="text-muted-foreground">{t('trace.scope')}</dt>
                                <dd className="font-mono break-all">{span.scope}</dd>
                              </>
                            )}
                            <dt className="text-muted-foreground">{t('trace.spanId')}</dt>
                            <dd className="font-mono break-all">{span.spanId}</dd>
                          </dl>
                          {span.events.length > 0 && (
                            <section className="flex flex-col gap-1">
                              <h3 className="font-semibold">{t('trace.events')}</h3>
                              <ul className="flex flex-col gap-1">
                                {span.events.map((event) => (
                                  <li
                                    key={`${event.offsetMs}-${event.name}`}
                                    className="flex flex-col gap-0.5"
                                  >
                                    <span>
                                      <span className="text-muted-foreground tabular-nums">
                                        {duration(event.offsetMs)}
                                      </span>{' '}
                                      <span className="font-mono">{event.name}</span>
                                    </span>
                                    {Object.keys(event.attributes).length > 0 && (
                                      <pre className="overflow-x-auto font-mono whitespace-pre-wrap break-all text-muted-foreground">
                                        {JSON.stringify(event.attributes, null, 2)}
                                      </pre>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </section>
                          )}
                          {[
                            [t('trace.attributes'), attributes],
                            [t('trace.resource'), resource],
                          ].map(([title, entries]) =>
                            (entries as [string, string][]).length === 0 ? null : (
                              <section key={title as string} className="flex flex-col gap-1">
                                <h3 className="font-semibold">{title as string}</h3>
                                <dl className="grid grid-cols-[minmax(7rem,max-content)_minmax(0,1fr)] gap-x-6 gap-y-1 font-mono">
                                  {(entries as [string, string][]).map(([key, value]) => (
                                    <div key={key} className="contents">
                                      <dt className="text-muted-foreground break-all">{key}</dt>
                                      <dd className="break-all">{value}</dd>
                                    </div>
                                  ))}
                                </dl>
                              </section>
                            ),
                          )}
                          {span.links.length > 0 && (
                            <section className="flex flex-col gap-1">
                              <h3 className="font-semibold">{t('trace.links')}</h3>
                              <ul className="flex flex-col gap-1 font-mono">
                                {span.links.map((link) => (
                                  <li key={`${link.traceId}-${link.spanId}`}>
                                    {/^[0-9a-f]{32}$/.test(link.traceId) ? (
                                      <Link
                                        href={`${base}/${link.traceId}`}
                                        className="text-brand underline-offset-2 hover:underline"
                                      >
                                        {link.traceId.slice(0, 8)}…
                                      </Link>
                                    ) : (
                                      link.traceId
                                    )}{' '}
                                    <span className="text-muted-foreground">{link.spanId}</span>
                                  </li>
                                ))}
                              </ul>
                            </section>
                          )}
                          {(span.dropped > 0 || span.masked > 0) && (
                            <p className="text-muted-foreground">
                              {[
                                span.masked > 0 ? t('trace.masked', { count: span.masked }) : '',
                                span.dropped > 0 ? t('trace.dropped', { count: span.dropped }) : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            </p>
                          )}
                        </div>
                      </details>
                    </li>
                  )
                })}
              </ol>
              {trace.spanCount > trace.spans.length && (
                <p className="pt-2 text-xs text-muted-foreground">
                  {t('trace.cut', { shown: trace.spans.length, count: trace.spanCount })}
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="font-display text-lg font-semibold">
                {t('trace.logs', { count: trace.logs.length })}
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {trace.logs.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('trace.noLogs')}</p>
            ) : (
              <ol className="flex flex-col divide-y divide-border font-mono text-xs">
                {trace.logs.slice(0, 100).map((line) => (
                  <li
                    key={`${line.timestamp}-${line.spanId}-${line.body.slice(0, 60)}`}
                    className="flex flex-col gap-0.5 py-1.5"
                  >
                    <span className="flex flex-wrap gap-2 text-muted-foreground">
                      <time dateTime={line.timestamp} className="tabular-nums">
                        {format.dateTime(new Date(line.timestamp), {
                          timeStyle: 'medium',
                          timeZone: data.timeZone,
                        })}
                      </time>
                      <span
                        className={cn(
                          'uppercase',
                          (line.level === 'error' || line.level === 'fatal') && 'text-destructive',
                          line.level === 'warn' && 'text-warn',
                        )}
                      >
                        {line.level}
                      </span>
                      {line.service && <span>{line.service}</span>}
                    </span>
                    <span className="break-words whitespace-pre-wrap">
                      {plainLogText(line.body)}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <Link href={logsHref} className="text-sm text-brand underline underline-offset-4">
              {t('trace.openLogs')}
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="font-display text-lg font-semibold">
                {t('trace.errorsTitle', { count: trace.errors.length })}
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {trace.errors.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('trace.noErrors')}</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {trace.errors.map((error) => {
                  const where = byId.get(error.projectId)
                  return (
                    <li key={`${error.issueId}-${error.eventId}`} className="py-2 text-sm">
                      {where ? (
                        <Link
                          href={`/p/${where.slug}/errors/${error.issueId}?event=${encodeURIComponent(error.eventId)}`}
                          className="font-medium text-brand underline-offset-4 hover:underline"
                        >
                          {error.type || t('trace.errorUntitled')}
                        </Link>
                      ) : (
                        <span className="font-medium">{error.type}</span>
                      )}
                      {error.value && (
                        <p className="break-words text-muted-foreground">{error.value}</p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {when(error.timestamp)}
                        {where && where.id !== product.id && ` · ${where.name}`}
                      </p>
                    </li>
                  )
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
