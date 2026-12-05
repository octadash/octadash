import { listUptimeLocations, locationsLastSeen } from '@octadash/db'
import { MapPinIcon, ServerIcon } from 'lucide-react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getFormatter, getTranslations } from 'next-intl/server'
import { SettingsHeader } from '@/components/settings-page'
import { StatusDot } from '@/components/status-dot'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { DeleteUptimeLocation, NewUptimeLocation } from '@/components/uptime-locations'
import { services } from '@/server/context'
import { isOwner, requireOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('uptimeLocations')
  return { title: t('title') }
}

/** A probe that sent nothing for this long has stopped counting. */
const QUIET_MS = 5 * 60_000

/**
 * Settings › Check locations (owners): the other places that check every
 * monitor of the install, when each last sent a check, and how to add one.
 * With more than one place, a monitor is down only when they agree.
 */
export default async function UptimeLocationsPage() {
  const { org } = await requireOrg()
  if (!isOwner(org.role)) redirect('/settings/general')
  const { db, clickhouse, env } = services()
  const [locations, seen, t, tc, format] = await Promise.all([
    listUptimeLocations(db),
    locationsLastSeen(clickhouse).catch(() => new Map<string, Date>()),
    getTranslations('uptimeLocations'),
    getTranslations('common'),
    getFormatter(),
  ])
  const now = Date.now()
  const places = locations.length + 1

  const add = (
    <NewUptimeLocation
      ingestUrl={env.OCTADASH_INGEST_URL}
      labels={{
        title: t('add'),
        intro: t('addIntro'),
        name: t('name'),
        nameHint: t('nameHint'),
        namePlaceholder: t('namePlaceholder'),
        create: t('create'),
        once: t('once'),
        run: t('run'),
        ways: { docker: t('ways.docker'), compose: t('ways.compose'), coolify: t('ways.coolify') },
        waysLabel: t('waysLabel'),
        after: t('after'),
        copy: tc('copy'),
        copied: tc('copied'),
        cancel: tc('cancel'),
        done: t('done'),
      }}
    />
  )

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader title={t('title')} intro={t('intro')} action={add} />

      <section
        aria-labelledby="locations-count"
        className="flex flex-col rounded-xl border border-border bg-card"
      >
        <h2 id="locations-count" className="border-b border-border px-4 py-3 text-sm font-semibold">
          {t('count', { count: places })}
        </h2>
        <ul className="divide-y divide-border">
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
            <ServerIcon className="size-4 text-muted-foreground" aria-hidden />
            <div className="flex min-w-48 flex-1 flex-col gap-0.5">
              <span className="text-sm font-medium">{t('thisServer')}</span>
              <span className="text-xs text-muted-foreground">{t('thisServerNote')}</span>
            </div>
          </li>
          {locations.map((location) => {
            const last = seen.get(location.id) ?? null
            const sending = last !== null && now - last.getTime() < QUIET_MS
            return (
              <li
                key={location.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
              >
                <MapPinIcon className="size-4 text-muted-foreground" aria-hidden />
                <div className="flex min-w-48 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {location.name}
                    <code className="text-xs text-muted-foreground">{location.prefix}…</code>
                  </span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <StatusDot status={sending ? 'up' : last ? 'down' : 'unknown'} />
                    {sending
                      ? t('sending', { when: format.relativeTime(last ?? new Date(), now) })
                      : last
                        ? t('stopped', { when: format.relativeTime(last, now) })
                        : t('waiting')}
                  </span>
                </div>
                <DeleteUptimeLocation
                  id={location.id}
                  labels={{
                    trigger: t('delete'),
                    title: t('deleteTitle', { name: location.name }),
                    body: t('deleteBody'),
                    cancel: tc('cancel'),
                  }}
                />
              </li>
            )
          })}
        </ul>
      </section>

      {locations.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MapPinIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <section aria-labelledby="rule-title" className="flex flex-col gap-2">
          <h2 id="rule-title" className="text-sm font-semibold">
            {t('ruleTitle')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('rule', { places })}</p>
        </section>
      )}
    </div>
  )
}
