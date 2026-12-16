import { listEventAlerts, listOpenIncidents, listSegments } from '@octadash/db'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { EventAlertDialog } from '@/components/event-alert-dialog'
import { InfoTip } from '@/components/info-tip'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { formValueOf, OPS_WITH_VALUE } from '@/lib/event-alerts'
import { services } from '@/server/context'

/**
 * Event alerts on Set up Product usage: the ones that watch this product (its
 * own and those for every product), each in one sentence, with the ones
 * crossing their limit now linking to their emergency.
 */
export async function EventAlertsCard({
  orgId,
  project,
  manager,
  events,
}: {
  orgId: string
  project: { id: string; slug: string; name: string }
  manager: boolean
  events: string[]
}) {
  const { db } = services()
  const [alerts, open, t, segmentRows] = await Promise.all([
    listEventAlerts(db, orgId, project.id),
    listOpenIncidents(db, orgId),
    getTranslations('eventAlerts'),
    listSegments(db, orgId, [project.id]),
  ])
  const segments = segmentRows.map((s) => ({ id: s.id, name: s.name }))
  const segmentName = new Map(segments.map((s) => [s.id, s.name]))
  const crossing = new Map(
    open
      .filter((i) => i.kind === 'event_alert' && i.project_id === project.id)
      .map((i) => [(i.data as { alertId?: string } | null)?.alertId ?? '', i.id]),
  )
  const windowLabel = (minutes: number) =>
    minutes < 60 ? t('minutes', { count: minutes }) : t('hours', { count: minutes / 60 })

  return (
    <Card id="alerts" className="scroll-mt-20">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle>
            <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
              {t('title')}
              <InfoTip label={t('infoLabel')} title={t('title')}>
                {t('info')}
              </InfoTip>
            </h2>
          </CardTitle>
          {manager && (
            <EventAlertDialog
              slug={project.slug}
              product={project.name}
              events={events}
              segments={segments}
            />
          )}
        </div>
        <p className="text-sm text-muted-foreground">{t('hint')}</p>
      </CardHeader>
      <CardContent>
        {alerts.length === 0 ? (
          <p className="text-sm text-muted-foreground">{manager ? t('empty') : t('emptyMember')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {alerts.map((alert) => {
              const incident = crossing.get(alert.id)
              const what =
                alert.measure === 'sum' && alert.measureProperty
                  ? t('sum', { property: alert.measureProperty, event: alert.event })
                  : alert.event
              const filters = alert.filters.map((f) =>
                [f.property, t(`ops.${f.op}`), OPS_WITH_VALUE.has(f.op) ? f.value : '']
                  .filter(Boolean)
                  .join(' '),
              )
              return (
                <li key={alert.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {alert.name}
                      {alert.projectId === null && (
                        <Badge variant="secondary">{t('everyProduct')}</Badge>
                      )}
                      {alert.segmentId && segmentName.has(alert.segmentId) && (
                        <Badge variant="outline">
                          {t('onlySegment', { name: segmentName.get(alert.segmentId) ?? '' })}
                        </Badge>
                      )}
                      {alert.level === 'signal' && <Badge variant="warn">{t('signal')}</Badge>}
                      {!alert.enabled && <Badge variant="outline">{t('off')}</Badge>}
                      {incident && (
                        <Badge variant="error" asChild>
                          <Link href={`/p/${project.slug}/emergencies/${incident}`}>
                            {t('crossing')}
                          </Link>
                        </Badge>
                      )}
                    </span>
                    <span className="text-xs break-words text-muted-foreground">
                      <code className="font-mono">{what}</code>
                      {filters.length > 0 && (
                        <> {t('where', { filters: filters.join(t('and')) })}</>
                      )}
                      {' · '}
                      {t('rule', {
                        comparison: alert.comparison,
                        threshold: alert.threshold,
                        window: windowLabel(alert.windowMinutes),
                      })}
                    </span>
                  </div>
                  {manager && (
                    <EventAlertDialog
                      slug={project.slug}
                      product={project.name}
                      events={events}
                      segments={segments}
                      alert={formValueOf(alert)}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
