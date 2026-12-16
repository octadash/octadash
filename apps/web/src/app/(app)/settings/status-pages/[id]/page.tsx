import {
  getStatusPage,
  listChannels,
  listStatusIncidents,
  listStatusSubscribers,
  STATUS_HISTORY_DAYS,
} from '@octadash/db'
import { isEmailIntegration } from '@octadash/integrations'
import { ArrowLeftIcon, ExternalLinkIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getTranslations } from 'next-intl/server'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import {
  DeleteStatusIncident,
  DeleteStatusPage,
  StatusComponentsForm,
  StatusIncidentDialog,
  StatusPageSettingsForm,
  StatusUpdateDialog,
} from '@/components/status-page-forms'
import { StatusSubscribers } from '@/components/status-subscribers'
import { Badge } from '@/components/ui/badge'
import { services } from '@/server/context'
import { canManage, requireWholeOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('statusPages')
  return { title: t('title') }
}

/**
 * One status page: its texts and address, the monitors it shows, and the
 * incidents written on it (or on another page, about a monitor it shows).
 */
export default async function StatusPageSettings({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
  const { org } = await requireWholeOrg()
  const { db, env } = services()
  const page = await getStatusPage(db, org.id, id)
  if (!page) notFound()
  const since = new Date(Date.now() - STATUS_HISTORY_DAYS * 86_400_000)
  const shownIds = page.components.map((c) => c.monitor_id)
  const manager = canManage(org.role)
  const [incidents, t, format, channels, subscribers] = await Promise.all([
    listStatusIncidents(db, org.id, { id: page.id, monitorIds: shownIds }, since),
    getTranslations('statusPages'),
    getFormatter(),
    manager ? listChannels(db, org.id) : [],
    manager ? listStatusSubscribers(db, org.id, page.id) : [],
  ])
  const base = env.OCTADASH_URL.replace(/\/+$/, '')
  const publicUrl = page.domain ? `https://${page.domain}` : `${base}/status/${page.slug}`
  const component = new Map(page.components.map((c) => [c.monitor_id, c]))
  const shown = page.components.map((c) => ({ monitorId: c.monitor_id, name: c.name }))
  const nameOf = (monitorId: string) => component.get(monitorId)?.name

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Link
        href="/settings/status-pages"
        className="flex items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon className="size-4" aria-hidden />
        {t('title')}
      </Link>
      <SettingsHeader
        title={page.title}
        intro={
          page.project_name
            ? t('coversProduct', { name: page.project_name })
            : t('coversGroup', { name: page.group_name ?? '' })
        }
        action={
          <a
            href={page.published ? publicUrl : `${base}/status/${page.slug}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted"
          >
            {page.published ? t('open') : t('preview')}
            <ExternalLinkIcon className="size-4" aria-hidden />
            <span className="sr-only">{t('newTab')}</span>
          </a>
        }
      />

      {!page.published && (
        <p role="note" className="rounded-lg border border-warn/50 bg-warn/10 px-4 py-3 text-sm">
          {t('draftNote')}
        </p>
      )}

      <SettingsCard title={t('incidentsTitle')}>
        <p className="text-sm text-muted-foreground">{t('incidentsIntro')}</p>
        <StatusIncidentDialog pages={[{ id: page.id, title: page.title, components: shown }]} />
        {incidents.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noIncidents')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {incidents.map((incident) => {
              const latest = incident.updates[0]
              const affects = incident.monitorIds.flatMap((m) => nameOf(m) ?? [])
              return (
                <li key={incident.id} className="flex flex-col gap-2 px-3 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{incident.title}</span>
                    <Badge variant={incident.resolvedAt ? 'secondary' : 'warn'}>
                      {t(`state.${incident.state}`)}
                    </Badge>
                    <Badge variant="outline">{t(`impact.${incident.impact}`)}</Badge>
                    {incident.pageId !== page.id && (
                      <Badge variant="outline">{t('fromOtherPage')}</Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t('started', {
                      when: format.dateTime(incident.startedAt, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }),
                    })}
                    {affects.length > 0 && ` · ${t('affectsList', { names: affects.join(', ') })}`}
                  </p>
                  {latest && <p className="line-clamp-2 text-sm">{latest.body}</p>}
                  <div className="flex flex-wrap gap-2">
                    <StatusUpdateDialog
                      incidentId={incident.id}
                      title={incident.title}
                      state={incident.state}
                    />
                    {manager && (
                      <DeleteStatusIncident incidentId={incident.id} title={incident.title} />
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </SettingsCard>

      {manager && (
        <>
          <SettingsCard title={t('componentsTitle')}>
            <p className="text-sm text-muted-foreground">{t('componentsIntro')}</p>
            {page.monitors.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noMonitors')}</p>
            ) : (
              <StatusComponentsForm
                pageId={page.id}
                monitors={[
                  // Shown ones first, in their order; then the others.
                  ...page.components.flatMap((c) => {
                    const m = page.monitors.find((x) => x.id === c.monitor_id)
                    return m
                      ? [
                          {
                            id: m.id,
                            monitorName: m.name,
                            productName: m.project_name,
                            shown: true,
                            name: c.name,
                            section: c.section,
                          },
                        ]
                      : []
                  }),
                  ...page.monitors
                    .filter((m) => !component.has(m.id))
                    .map((m) => ({
                      id: m.id,
                      monitorName: m.name,
                      productName: m.project_name,
                      shown: false,
                      name: m.name,
                      section: page.group_id ? m.project_name : '',
                    })),
                ]}
              />
            )}
          </SettingsCard>

          <SettingsCard title={t('subscribers.title')}>
            <StatusSubscribers
              pageId={page.id}
              channelId={page.email_channel_id}
              channels={channels
                .filter(
                  (c) =>
                    isEmailIntegration(c.integration) &&
                    (c.enabled || c.id === page.email_channel_id),
                )
                .map((c) => ({ id: c.id, name: c.name }))}
              subscribers={subscribers.map((s) => ({
                id: s.id,
                email: s.email,
                systems: s.monitorIds
                  ? s.monitorIds.flatMap((m) => nameOf(m) ?? []).join(', ')
                  : null,
                confirmed: Boolean(s.confirmedAt),
                since: format.dateTime(s.createdAt, { dateStyle: 'medium' }),
              }))}
            />
          </SettingsCard>

          <SettingsCard title={t('pageTitle')}>
            <StatusPageSettingsForm
              page={{
                id: page.id,
                title: page.title,
                intro: page.intro,
                locale: page.locale,
                slug: page.slug,
                domain: page.domain,
                published: page.published,
              }}
              pathPrefix={`${base}/status/`}
            />
          </SettingsCard>

          <SettingsCard title={t('deleteSection')} tone="danger">
            <p className="text-sm text-muted-foreground">{t('deleteBody')}</p>
            <DeleteStatusPage pageId={page.id} title={page.title} />
          </SettingsCard>
        </>
      )}
    </div>
  )
}
