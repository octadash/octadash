import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CircleHelpIcon,
  WrenchIcon,
  XCircleIcon,
} from 'lucide-react'
import { getTranslations } from 'next-intl/server'
import { StatusSubscribe } from '@/components/status-subscribe'
import type { ComponentState, DayState, OverallState } from '@/lib/status-page'
import { cn } from '@/lib/utils'
import type { PublicStatus } from '@/server/status-page'

const DAY_COLOR: Record<DayState, string> = {
  up: 'bg-ok',
  partial: 'bg-warn',
  down: 'bg-error',
  maintenance: 'bg-brand/60',
  none: 'bg-muted-foreground/25',
}

const STATE_COLOR: Record<ComponentState, string> = {
  up: 'text-ok',
  down: 'text-error',
  maintenance: 'text-brand',
  unknown: 'text-muted-foreground',
}

const OVERALL_STYLE: Record<OverallState, string> = {
  up: 'border-ok/40 bg-ok/10',
  maintenance: 'border-brand/40 bg-brand/10',
  degraded: 'border-warn/50 bg-warn/10',
  partial: 'border-error/40 bg-error/10',
  major: 'border-error/60 bg-error/15',
  unknown: 'border-border bg-card',
}

function OverallIcon({ state }: { state: OverallState }) {
  const props = { className: 'size-6 shrink-0', 'aria-hidden': true } as const
  if (state === 'up')
    return <CheckCircle2Icon {...props} className={cn(props.className, 'text-ok')} />
  if (state === 'maintenance')
    return <WrenchIcon {...props} className={cn(props.className, 'text-brand')} />
  if (state === 'degraded')
    return <AlertTriangleIcon {...props} className={cn(props.className, 'text-warn')} />
  if (state === 'unknown')
    return <CircleHelpIcon {...props} className={cn(props.className, 'text-muted-foreground')} />
  return <XCircleIcon {...props} className={cn(props.className, 'text-error')} />
}

/**
 * A public status page: the line at the top, maintenance and open incidents,
 * each component with its 90 days, then what happened before. The language is
 * the page's, not the visitor's; times are in the organization's time zone,
 * and say so.
 */
export async function StatusPageView({ status }: { status: PublicStatus }) {
  const t = await getTranslations({ locale: status.locale, namespace: 'statusPage' })
  const zone = status.timeZone
  const dateTime = new Intl.DateTimeFormat(status.locale, {
    timeZone: zone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const dateOnly = new Intl.DateTimeFormat(status.locale, {
    timeZone: zone,
    day: 'numeric',
    month: 'short',
  })
  const dayLabel = (day: string) => dateOnly.format(new Date(`${day}T12:00:00Z`))
  const percent = new Intl.NumberFormat(status.locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  const now = status.generatedAt
  const open = status.incidents.filter((i) => !i.resolvedAt)
  const past = status.incidents.filter((i) => i.resolvedAt)
  const upcoming = status.maintenance.filter((m) => m.endsAt > now)
  const done = status.maintenance.filter((m) => m.endsAt <= now)

  return (
    <div lang={status.locale} className="min-h-dvh bg-background text-foreground">
      <main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-10 sm:py-14">
        {!status.published && (
          <p role="note" className="rounded-lg border border-warn/50 bg-warn/10 px-4 py-2 text-sm">
            {t('draft')}
          </p>
        )}
        <header className="flex flex-col gap-2">
          <h1 className="font-display text-3xl font-semibold">{status.title}</h1>
          {status.intro && (
            <p className="whitespace-pre-line text-muted-foreground">{status.intro}</p>
          )}
        </header>

        <section
          aria-live="polite"
          className={cn(
            'flex items-center gap-3 rounded-xl border px-5 py-4',
            OVERALL_STYLE[status.overall],
          )}
        >
          <OverallIcon state={status.overall} />
          <div className="flex flex-col">
            <h2 className="text-lg font-semibold">{t(`overall.${status.overall}`)}</h2>
            <p className="text-xs text-muted-foreground">
              {t('updated', { when: dateTime.format(now), zone })}
            </p>
          </div>
        </section>

        {upcoming.length > 0 && (
          <section aria-labelledby="maintenance-title" className="flex flex-col gap-3">
            <h2 id="maintenance-title" className="text-lg font-semibold">
              {t('maintenanceTitle')}
            </h2>
            {upcoming.map((m) => (
              <article
                key={`${m.title}-${m.startsAt.toISOString()}`}
                className="flex flex-col gap-1.5 rounded-xl border border-brand/40 bg-card p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <WrenchIcon className="size-4 text-brand" aria-hidden />
                  <h3 className="font-semibold">{m.title}</h3>
                  <span className="rounded-full bg-brand/15 px-2 py-0.5 text-xs font-medium">
                    {m.startsAt <= now ? t('maintenanceNow') : t('maintenanceScheduled')}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t('maintenanceWhen', {
                    from: dateTime.format(m.startsAt),
                    to: dateTime.format(m.endsAt),
                  })}
                  {m.repeat && ` · ${t(`repeat.${m.repeat}`)}`}
                </p>
                {m.body && <p className="whitespace-pre-line text-sm">{m.body}</p>}
                <p className="text-xs text-muted-foreground">
                  {t('affects', { names: m.components.join(', ') })}
                </p>
              </article>
            ))}
          </section>
        )}

        {open.length > 0 && (
          <section aria-labelledby="open-title" className="flex flex-col gap-3">
            <h2 id="open-title" className="text-lg font-semibold">
              {t('openTitle')}
            </h2>
            {open.map((incident) => (
              <Incident
                key={`${incident.title}-${incident.startedAt.toISOString()}`}
                incident={incident}
                format={(d) => dateTime.format(d)}
                t={t}
              />
            ))}
          </section>
        )}

        <section aria-labelledby="components-title" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="components-title" className="text-lg font-semibold">
              {t('componentsTitle')}
            </h2>
            <p className="text-xs text-muted-foreground">{t('daysNote', { days: 90 })}</p>
          </div>
          {status.sections.length === 0 && (
            <p className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
              {t('noComponents')}
            </p>
          )}
          {!status.complete && (
            <p role="note" className="text-sm text-muted-foreground">
              {t('partial')}
            </p>
          )}
          {status.sections.map((section) => (
            <div
              key={section.name || '-'}
              className="flex flex-col rounded-xl border border-border bg-card"
            >
              {section.name && (
                <h3 className="border-b border-border px-4 py-3 text-sm font-semibold">
                  {section.name}
                </h3>
              )}
              <ul className="divide-y divide-border">
                {section.components.map((component) => {
                  const bad = component.days.filter(
                    (d) => d.state === 'down' || d.state === 'partial',
                  )
                  return (
                    <li key={component.name} className="flex flex-col gap-2 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">{component.name}</span>
                        <span className={cn('text-sm font-medium', STATE_COLOR[component.state])}>
                          {component.maintenanceUntil
                            ? t('maintenanceUntil', {
                                when: dateTime.format(component.maintenanceUntil),
                              })
                            : t(`state.${component.state}`)}
                        </span>
                      </div>
                      <div aria-hidden className="flex h-8 items-stretch gap-px">
                        {component.days.map((d) => (
                          <span
                            key={d.day}
                            title={`${dayLabel(d.day)}: ${t(`day.${d.state}`)}${
                              d.checks > 0
                                ? ` (${percent.format(((d.checks - d.downs) / d.checks) * 100)}%)`
                                : ''
                            }`}
                            className={cn('min-w-0 flex-1 rounded-[2px]', DAY_COLOR[d.state])}
                          />
                        ))}
                      </div>
                      <div className="flex justify-between text-xs text-muted-foreground">
                        <span aria-hidden>{t('daysAgo', { days: 90 })}</span>
                        <span>
                          {component.uptime === null
                            ? t('noData')
                            : t('uptime', { percent: percent.format(component.uptime) })}
                        </span>
                        <span aria-hidden>{t('today')}</span>
                      </div>
                      <p className="sr-only">
                        {bad.length === 0
                          ? t('srNoProblems')
                          : t('srProblems', {
                              count: bad.length,
                              days: bad.map((d) => dayLabel(d.day)).join(', '),
                            })}
                      </p>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {(['up', 'partial', 'down', 'maintenance', 'none'] as const).map((state) => (
              <li key={state} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-[2px]', DAY_COLOR[state])} />
                {t(`legend.${state}`)}
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="past-title" className="flex flex-col gap-3">
          <h2 id="past-title" className="text-lg font-semibold">
            {t('pastTitle')}
          </h2>
          {past.length === 0 && done.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noPast', { days: 90 })}</p>
          ) : (
            <>
              {past.map((incident) => (
                <Incident
                  key={`${incident.title}-${incident.startedAt.toISOString()}`}
                  incident={incident}
                  format={(d) => dateTime.format(d)}
                  t={t}
                />
              ))}
              {done.map((m) => (
                <article
                  key={`${m.title}-${m.startsAt.toISOString()}`}
                  className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <WrenchIcon className="size-4 text-muted-foreground" aria-hidden />
                    <h3 className="font-semibold">{m.title}</h3>
                    <span className="text-xs text-muted-foreground">{t('maintenanceDone')}</span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {t('maintenanceWhen', {
                      from: dateTime.format(m.startsAt),
                      to: dateTime.format(m.endsAt),
                    })}
                  </p>
                </article>
              ))}
            </>
          )}
        </section>

        {status.subscribe && (
          <StatusSubscribe
            slug={status.slug}
            systems={status.subscribe.systems}
            labels={{
              title: t('subscribe.title'),
              intro: t('subscribe.intro'),
              email: t('subscribe.email'),
              placeholder: t('subscribe.placeholder'),
              every: t('subscribe.every'),
              some: t('subscribe.some'),
              systems: t('subscribe.systems'),
              submit: t('subscribe.submit'),
              sent: t('subscribe.sent'),
            }}
          />
        )}

        <footer className="border-t border-border pt-4 text-xs text-muted-foreground">
          <a
            href="https://octadash.com"
            className="underline-offset-4 hover:underline focus-visible:underline"
          >
            {t('poweredBy')}
          </a>
        </footer>
      </main>
    </div>
  )
}

type Translate = Awaited<ReturnType<typeof getTranslations<'statusPage'>>>

function Incident({
  incident,
  format,
  t,
}: {
  incident: PublicStatus['incidents'][number]
  format: (date: Date) => string
  t: Translate
}) {
  const resolved = Boolean(incident.resolvedAt)
  return (
    <article
      className={cn(
        'flex flex-col gap-3 rounded-xl border bg-card p-4',
        resolved
          ? 'border-border'
          : incident.impact === 'minor'
            ? 'border-warn/50'
            : 'border-error/50',
      )}
    >
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">{incident.title}</h3>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
            {t(`impact.${incident.impact}`)}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {resolved && incident.resolvedAt
            ? t('lasted', { from: format(incident.startedAt), to: format(incident.resolvedAt) })
            : t('since', { when: format(incident.startedAt) })}
          {incident.components.length > 0 &&
            ` · ${t('affects', { names: incident.components.join(', ') })}`}
        </p>
      </div>
      <ol className="flex flex-col gap-2 border-l-2 border-border pl-3">
        {incident.updates.map((u) => (
          <li key={u.at.toISOString()} className="flex flex-col gap-0.5">
            <p className="text-sm">
              <span className="font-semibold">{t(`stateName.${u.state}`)}</span>
              {' · '}
              <span className="whitespace-pre-line">{u.body}</span>
            </p>
            <time dateTime={u.at.toISOString()} className="text-xs text-muted-foreground">
              {format(u.at)}
            </time>
          </li>
        ))}
      </ol>
    </article>
  )
}
