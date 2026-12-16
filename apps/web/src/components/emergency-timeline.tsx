import { CheckIcon, CircleIcon, TriangleIcon } from 'lucide-react'
import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { describeFailure } from '@/lib/monitors'
import { statusCodeOf } from '@/lib/uptime-board'
import type { TimelineEntry } from '@/server/emergency'

/**
 * An incident's record, oldest first: what fired, who was told, who took it,
 * the notes and how it ended. The emergency page and its post-mortem show
 * the same one.
 */
export async function EmergencyTimeline({
  timeline,
  timeZone,
}: {
  timeline: TimelineEntry[]
  timeZone: string
}) {
  const [t, tu, locale] = await Promise.all([
    getTranslations('emergency'),
    getTranslations('uptime'),
    getLocale(),
  ])
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone })
  const readable = (r: string) =>
    statusCodeOf(r)
      ? t('httpStatus', { code: statusCodeOf(r) as string })
      : describeFailure(r, (key, values) => tu(`failure.${key}`, values))
  const actionText = (entry: TimelineEntry & { kind: 'action' }) =>
    t(entry.ok ? 'entry.actionOk' : 'entry.actionFailed', {
      name: entry.name,
      action: entry.action,
      status: entry.status === null ? '—' : String(entry.status),
    })

  return (
    <ol className="flex flex-col gap-3">
      {timeline.map((entry, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the record only grows at the end
        <li key={i} className="grid grid-cols-[4.5rem_1rem_minmax(0,1fr)] gap-2 text-sm">
          <time dateTime={entry.at.toISOString()} className="text-muted-foreground tabular-nums">
            {time.format(entry.at)}
          </time>
          <span className="pt-1">{ENTRY_ICON[entry.kind]}</span>
          <div className="flex flex-col gap-0.5">{describe(entry)}</div>
        </li>
      ))}
    </ol>
  )

  function describe(entry: TimelineEntry): ReactNode {
    switch (entry.kind) {
      case 'firstFailure':
        return (
          <span>
            {entry.ms === null
              ? t('entry.firstFailure', { reason: readable(entry.reason) })
              : t('entry.firstFailureIn', { reason: readable(entry.reason), ms: entry.ms })}
          </span>
        )
      case 'opened':
        return (
          <span>
            {entry.by
              ? t('entry.openedBy', { name: entry.by })
              : entry.failures
                ? t('entry.openedAfter', { count: entry.failures })
                : t('entry.opened')}
          </span>
        )
      case 'paged':
        return (
          <>
            <span>
              {entry.to.length === 0
                ? t('entry.pagedNobody', { step: entry.step })
                : t('entry.paged', { step: entry.step, round: entry.round + 1 })}
            </span>
            {entry.to.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {entry.to.map((to, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: two people may share a name
                  <span key={`${to.name}-${i}`}>
                    {i > 0 && ' · '}
                    {to.schedule
                      ? t('entry.onCallIn', { name: to.name, schedule: to.schedule })
                      : to.name}{' '}
                    {to.ok
                      ? '✓'
                      : `✕ ${to.error === 'no-email-channel' ? t('entry.noEmailChannel') : (to.error ?? '')}`}
                    <span className="sr-only">{to.ok ? t('entry.sent') : t('entry.failed')}</span>
                  </span>
                ))}
              </span>
            )}
          </>
        )
      case 'escalated':
        return <span>{t('entry.escalated', { rounds: entry.rounds, policy: entry.policy })}</span>
      case 'sameIp':
        return (
          <span>
            {t('entry.sameIp', {
              product: entry.product,
              name: entry.name,
              time: time.format(entry.at),
            })}
          </span>
        )
      case 'told':
        return (
          <>
            <span>{entry.event === 'open' ? t('entry.told') : t('entry.toldOver')}</span>
            <span className="text-xs text-muted-foreground">
              {entry.channels.map((c, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two channels may share a name
                <span key={`${c.name}-${i}`}>
                  {i > 0 && ' · '}
                  {c.name} {c.ok ? '✓' : `✕ ${c.error ?? ''}`}
                  <span className="sr-only">{c.ok ? t('entry.sent') : t('entry.failed')}</span>
                </span>
              ))}
            </span>
          </>
        )
      case 'took':
        return (
          <>
            <span>
              {entry.first
                ? t('entry.took', { name: entry.name })
                : t('entry.tookOver', { name: entry.name })}
              {entry.via && ` · ${t('entry.via', { chat: entry.via })}`}
            </span>
            {entry.first && (
              <span className="text-xs text-muted-foreground">{t('entry.tookHint')}</span>
            )}
          </>
        )
      case 'note':
        return (
          <>
            <span>
              <strong className="font-medium">{entry.name}</strong>: “{entry.body}”
            </span>
            {entry.mentioned.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {t('entry.mentioned', { names: entry.mentioned.join(', ') })}
              </span>
            )}
          </>
        )
      case 'closed':
        return (
          <span>
            {t('entry.closed', { name: entry.name })} “{entry.body}”
          </span>
        )
      case 'resolved':
        return <span>{t('entry.resolved')}</span>
      case 'action':
        return <span>{actionText(entry)}</span>
    }
  }
}

const ENTRY_ICON: Record<TimelineEntry['kind'], ReactNode> = {
  firstFailure: <TriangleIcon className="size-3 fill-current text-error" aria-hidden />,
  opened: <TriangleIcon className="size-3 fill-current text-error" aria-hidden />,
  sameIp: <TriangleIcon className="size-3 text-error" aria-hidden />,
  told: <CircleIcon className="size-2.5 fill-current text-muted-foreground" aria-hidden />,
  took: <CircleIcon className="size-2.5 fill-current text-ok" aria-hidden />,
  note: <CircleIcon className="size-2.5 fill-current text-muted-foreground" aria-hidden />,
  closed: <CheckIcon className="size-3 text-ok" aria-hidden />,
  resolved: <CheckIcon className="size-3 text-ok" aria-hidden />,
  paged: <CircleIcon className="size-2.5 fill-current text-warn" aria-hidden />,
  escalated: <TriangleIcon className="size-3 text-warn" aria-hidden />,
  action: <CircleIcon className="size-2.5 fill-current text-brand" aria-hidden />,
}

/** The same record as plain lines ("10:02 · Taken by Ana"), for the Markdown copy. */
export async function timelineLines(timeline: TimelineEntry[], timeZone: string) {
  const [t, tu, locale] = await Promise.all([
    getTranslations('emergency'),
    getTranslations('uptime'),
    getLocale(),
  ])
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone })
  const readable = (r: string) =>
    statusCodeOf(r)
      ? t('httpStatus', { code: statusCodeOf(r) as string })
      : describeFailure(r, (key, values) => tu(`failure.${key}`, values))
  const actionText = (entry: TimelineEntry & { kind: 'action' }) =>
    t(entry.ok ? 'entry.actionOk' : 'entry.actionFailed', {
      name: entry.name,
      action: entry.action,
      status: entry.status === null ? '—' : String(entry.status),
    })
  const mark = (ok: boolean, error: string | null) => (ok ? '✓' : `✕ ${error ?? ''}`.trim())
  const text = (entry: TimelineEntry): string => {
    switch (entry.kind) {
      case 'firstFailure':
        return entry.ms === null
          ? t('entry.firstFailure', { reason: readable(entry.reason) })
          : t('entry.firstFailureIn', { reason: readable(entry.reason), ms: entry.ms })
      case 'opened':
        return entry.by
          ? t('entry.openedBy', { name: entry.by })
          : entry.failures
            ? t('entry.openedAfter', { count: entry.failures })
            : t('entry.opened')
      case 'paged':
        return entry.to.length === 0
          ? t('entry.pagedNobody', { step: entry.step })
          : `${t('entry.paged', { step: entry.step, round: entry.round + 1 })}: ${entry.to
              .map((to) => `${to.name} ${mark(to.ok, to.error)}`)
              .join(', ')}`
      case 'escalated':
        return t('entry.escalated', { rounds: entry.rounds, policy: entry.policy })
      case 'sameIp':
        return t('entry.sameIp', {
          product: entry.product,
          name: entry.name,
          time: time.format(entry.at),
        })
      case 'told':
        return `${entry.event === 'open' ? t('entry.told') : t('entry.toldOver')}: ${entry.channels
          .map((c) => `${c.name} ${mark(c.ok, c.error)}`)
          .join(', ')}`
      case 'took':
        return `${
          entry.first
            ? t('entry.took', { name: entry.name })
            : t('entry.tookOver', { name: entry.name })
        }${entry.via ? ` · ${t('entry.via', { chat: entry.via })}` : ''}`
      case 'note':
        return `${entry.name}: “${entry.body}”`
      case 'closed':
        return `${t('entry.closed', { name: entry.name })} “${entry.body}”`
      case 'resolved':
        return t('entry.resolved')
      case 'action':
        return actionText(entry)
    }
  }
  return timeline.map((entry) => `${time.format(entry.at)} · ${text(entry).replace(/\s+/g, ' ')}`)
}
