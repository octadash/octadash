import {
  getOrganizationSettings,
  listMaintenance,
  listOrgMonitors,
  listProjects,
} from '@octadash/db'
import { WrenchIcon } from 'lucide-react'
import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import {
  DeleteMaintenance,
  EndMaintenance,
  MaintenanceDialog,
} from '@/components/maintenance-dialog'
import { SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { instantToLocal, maintenancePhase } from '@/lib/maintenance'
import { services } from '@/server/context'
import { canManage, requireWholeOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('maintenance')
  return { title: t('title') }
}

/** Ended windows are listed this long. */
const PAST_DAYS = 30

/**
 * Settings › Maintenance: planned times when emergencies do not open for the
 * products or monitors they cover, shown ahead on the status pages.
 */
export default async function MaintenancePage() {
  const { org } = await requireWholeOrg()
  const { db } = services()
  const now = new Date()
  const [settings, windows, projects, monitors, t, locale] = await Promise.all([
    getOrganizationSettings(db, org.id),
    listMaintenance(db, org.id, { since: new Date(now.getTime() - PAST_DAYS * 86_400_000) }),
    listProjects(db, org.id),
    listOrgMonitors(db, org.id),
    getTranslations('maintenance'),
    getLocale(),
  ])
  const manager = canManage(org.role)
  const zone = settings.timeZone
  const products = projects.map((p) => ({
    id: p.id,
    name: p.name,
    monitors: monitors
      .filter((m) => m.project_id === p.id)
      .map((m) => ({ id: m.id, name: m.name })),
  }))
  const when = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const hour = 3_600_000
  const nextHour = Math.ceil(now.getTime() / hour) * hour
  const defaults = {
    startsAt: instantToLocal(new Date(nextHour), zone),
    endsAt: instantToLocal(new Date(nextHour + hour), zone),
  }
  const current = windows.filter((w) => maintenancePhase(w, now) !== 'past')
  const past = windows.filter((w) => maintenancePhase(w, now) === 'past').reverse()

  const untilFormat = new Intl.DateTimeFormat(locale, { timeZone: zone, dateStyle: 'medium' })
  const row = (w: (typeof windows)[number]) => {
    const phase = maintenancePhase(w, now)
    return (
      <li key={w.id} className="flex flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{w.title}</span>
          <Badge variant={phase === 'now' ? 'brand' : phase === 'next' ? 'outline' : 'secondary'}>
            {t(`phase.${phase}`)}
          </Badge>
          {w.repeat && phase !== 'past' && (
            <Badge variant="outline">
              {w.repeatUntil
                ? t('repeatsUntil', {
                    every: t(`every.${w.repeat}`),
                    until: untilFormat.format(w.repeatUntil),
                  })
                : t(`every.${w.repeat}`)}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {t('when', { from: when.format(w.startsAt), to: when.format(w.endsAt), zone })}
        </p>
        <p className="text-xs text-muted-foreground">
          {t('coversList', {
            names: w.targets
              .map((target) =>
                target.monitorName
                  ? `${target.projectName} › ${target.monitorName}`
                  : t('wholeOf', { name: target.projectName }),
              )
              .join(', '),
          })}
        </p>
        {w.body && <p className="line-clamp-2 text-sm">{w.body}</p>}
        {manager && (
          <div className="flex flex-wrap gap-2">
            {phase !== 'past' && (
              <MaintenanceDialog
                products={products}
                timeZone={zone}
                defaults={defaults}
                draft={{
                  id: w.id,
                  title: w.title,
                  body: w.body,
                  startsAt: instantToLocal(w.startsAt, zone),
                  endsAt: instantToLocal(w.endsAt, zone),
                  repeat: w.repeat,
                  repeatUntil: w.repeatUntil
                    ? instantToLocal(w.repeatUntil, zone).slice(0, 10)
                    : '',
                  whole: w.targets.filter((x) => !x.monitorId).map((x) => x.projectId),
                  monitors: w.targets.flatMap((x) =>
                    x.monitorId ? [`${x.projectId}:${x.monitorId}`] : [],
                  ),
                }}
              />
            )}
            {phase !== 'past' && (
              <EndMaintenance windowId={w.id} phase={phase} repeating={Boolean(w.repeat)} />
            )}
            <DeleteMaintenance windowId={w.id} title={w.title} />
          </div>
        )}
      </li>
    )
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader
        title={t('title')}
        intro={t('intro')}
        action={
          manager && products.length > 0 ? (
            <MaintenanceDialog products={products} timeZone={zone} defaults={defaults} />
          ) : undefined
        }
      />

      {current.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <WrenchIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <section aria-labelledby="maintenance-current" className="flex flex-col gap-2">
          <h2 id="maintenance-current" className="text-sm font-semibold">
            {t('currentTitle')}
          </h2>
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
            {current.map(row)}
          </ul>
        </section>
      )}

      {past.length > 0 && (
        <section aria-labelledby="maintenance-past" className="flex flex-col gap-2">
          <h2 id="maintenance-past" className="text-sm font-semibold">
            {t('pastTitle', { days: PAST_DAYS })}
          </h2>
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
            {past.map(row)}
          </ul>
        </section>
      )}

      <section aria-labelledby="maintenance-how" className="flex flex-col gap-2">
        <h2 id="maintenance-how" className="text-sm font-semibold">
          {t('howTitle')}
        </h2>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
          <li>{t('howWhole')}</li>
          <li>{t('howMonitor')}</li>
          <li>{t('howEnd')}</li>
          <li>{t('howStatus')}</li>
          <li>{t('howRepeat')}</li>
        </ul>
      </section>
    </div>
  )
}
