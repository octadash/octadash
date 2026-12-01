import { getOrganizationSettings, listServiceWatches, productServices } from '@octadash/db'
import { getLocale, getTranslations } from 'next-intl/server'
import { services } from '@/server/context'
import { InfoTip } from './info-tip'
import { ServiceWatchForm, type ServiceWatchLabels, type WatchMode } from './service-watch-form'

/** How far back the list looks for services: a week and a day, as the quiet check forgets them. */
const LOOK_BACK_DAYS = 8

/** The words of the service watch form, for one service. */
export async function serviceWatchLabels(service: string): Promise<ServiceWatchLabels> {
  const t = await getTranslations('alerts.serviceWatch')
  return {
    group: t('group', { service }),
    modes: { auto: t('modes.auto'), off: t('modes.off'), fixed: t('modes.fixed') },
    hints: { auto: t('hints.auto'), off: t('hints.off'), fixed: t('hints.fixed') },
    minutes: t('minutes'),
    minutesUnit: t('minutesUnit'),
    saved: t('saved'),
  }
}

/** How one service of a product is watched now: automatic when it has no setting. */
export async function serviceWatchOf(orgId: string, projectId: string, service: string) {
  const watch = (await listServiceWatches(services().db, orgId, projectId)).find(
    (w) => w.service === service,
  )
  return { mode: (watch?.mode ?? 'auto') as WatchMode, minutes: watch?.minutes ?? null }
}

/**
 * Under "Service went quiet" on a product's alert rules: each service the
 * product sent from in the last week, and the ones set by hand that went
 * silent since, each with how it is watched.
 */
export async function ServiceWatches({
  orgId,
  project,
  canEdit,
}: {
  orgId: string
  project: { id: string; slug: string }
  canEdit: boolean
}) {
  const { db, clickhouse } = services()
  const since = new Date(Date.now() - LOOK_BACK_DAYS * 86_400_000)
  const [heard, watches, settings, t, locale] = await Promise.all([
    productServices(clickhouse, orgId, project.id, since).catch(() => []),
    listServiceWatches(db, orgId, project.id),
    getOrganizationSettings(db, orgId),
    getTranslations('alerts.serviceWatch'),
    getLocale(),
  ])
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: settings.timeZone,
  })
  const rows = [
    ...heard.map((s) => ({ service: s.service, last: s.last as Date | null })),
    ...watches
      .filter((w) => !heard.some((s) => s.service === w.service))
      .map((w) => ({ service: w.service, last: null })),
  ]
  return (
    <section aria-labelledby="service-watches" className="flex flex-col gap-3 px-4 py-4">
      <div className="flex max-w-xl flex-col gap-1">
        <h3 id="service-watches" className="flex items-center gap-1.5 text-sm font-medium">
          {t('title')}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </h3>
        <p className="text-sm text-muted-foreground">{t('intro')}</p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border border-border">
          {
            await Promise.all(
              rows.map(async (row) => {
                const watch = watches.find((w) => w.service === row.service)
                return (
                  <li key={row.service} className="px-3 py-3">
                    <ServiceWatchForm
                      slug={project.slug}
                      service={row.service}
                      mode={watch?.mode ?? 'auto'}
                      minutes={watch?.minutes ?? null}
                      canEdit={canEdit}
                      labels={await serviceWatchLabels(row.service)}
                    >
                      <span className="flex flex-col">
                        <span className="font-mono text-sm">{row.service}</span>
                        <span className="text-xs text-muted-foreground">
                          {row.last ? t('last', { time: when.format(row.last) }) : t('notLately')}
                        </span>
                      </span>
                    </ServiceWatchForm>
                  </li>
                )
              }),
            )
          }
        </ul>
      )}
    </section>
  )
}
