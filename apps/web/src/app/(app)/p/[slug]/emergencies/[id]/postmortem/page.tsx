import { getOrganizationSettings } from '@octadash/db'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { EmergencyTimeline, timelineLines } from '@/components/emergency-timeline'
import { InfoTip } from '@/components/info-tip'
import { PostmortemEditor } from '@/components/postmortem-editor'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { usdMicros } from '@/lib/ai-money'
import { duration } from '@/lib/duration'
import { TITLE_KINDS, titleValues } from '@/lib/incident-title'
import { aiReady } from '@/server/ai-explain'
import { services } from '@/server/context'
import { loadPostmortem } from '@/server/postmortems'
import { canManage, requireOrg } from '@/server/session'

const FAILURES = [
  'key',
  'model',
  'limit',
  'refused',
  'timeout',
  'provider',
  'answer',
  'lost',
] as const
const PARTS = ['summary', 'impact', 'cause', 'resolution', 'actions'] as const

/**
 * The post-mortem of one incident: what the team wrote about it (summary,
 * impact, cause, what fixed it and the actions), its review state, an AI
 * draft of the empty parts, and the incident's own timeline, which nobody
 * edits.
 */
export default async function PostmortemPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>
}) {
  const { slug, id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const { org, access } = await requireOrg()
  const [view, settings, setting, t, te, ta, locale] = await Promise.all([
    loadPostmortem(org.id, id, access),
    getOrganizationSettings(services().db, org.id),
    aiReady(org.id),
    getTranslations('postmortem'),
    getTranslations('emergency'),
    getTranslations('ai.explain'),
    getLocale(),
  ])
  if (!view || view.emergency.incident.project_slug !== slug) notFound()
  const { emergency, postmortem, draft, people } = view
  const { incident, data } = emergency
  const timeZone = settings.timeZone
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  })
  const open = incident.resolved_at === null
  const kind = (TITLE_KINDS as readonly string[]).includes(incident.kind) ? incident.kind : 'other'
  const name = typeof data.name === 'string' ? data.name : (incident.monitor_name ?? '')
  const title = te(open ? `titles.${kind}` : `titlesOver.${kind}`, {
    ...titleValues(incident.project_name, data, name),
    count: Array.isArray(data.findings) ? data.findings.length : 0,
  })
  const told = Math.max(incident.started_at.getTime(), incident.notify_after.getTime())
  const facts = [
    { label: t('facts.started'), value: when.format(incident.started_at) },
    {
      label: t('facts.told'),
      value: incident.acknowledged_at
        ? duration(locale, Math.max(0, incident.acknowledged_at.getTime() - told))
        : t('facts.nobody'),
    },
    ...(incident.acknowledged_name
      ? [{ label: t('facts.tookBy'), value: incident.acknowledged_name }]
      : []),
    {
      label: t('facts.lasted'),
      value: incident.resolved_at
        ? duration(locale, incident.resolved_at.getTime() - incident.started_at.getTime())
        : t('facts.ongoing'),
    },
  ]
  const status = postmortem?.status ?? 'draft'
  const nameOf = (userId: string | null) => (userId && people.get(userId)) || t('someone')
  const aiState = draft?.status === 'running' ? 'running' : setting ? 'ready' : null
  const filled = draft?.status === 'done' ? (draft.answer?.filled ?? []) : null
  const reason =
    draft?.status === 'failed'
      ? FAILURES.includes(draft.error as (typeof FAILURES)[number])
        ? (draft.error as (typeof FAILURES)[number])
        : 'provider'
      : null

  return (
    <div className="flex flex-col gap-6">
      <nav aria-label={t('trail')} className="text-sm text-muted-foreground">
        <Link href={`/p/${slug}`} className="text-brand underline underline-offset-2">
          {incident.project_name}
        </Link>{' '}
        /{' '}
        <Link
          href={`/p/${slug}/emergencies/${incident.id}`}
          className="text-brand underline underline-offset-2"
        >
          {title}
        </Link>{' '}
        / {t('title')}
      </nav>

      <header className="flex max-w-3xl flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant={status === 'done' ? 'secondary' : 'outline'}>
            <span className="sr-only">{t('statusLabel')}: </span>
            {t(`status.${status}`)}
          </Badge>
          <InfoTip label={t('infoLabel', { part: t('statusLabel') })} title={t('statusLabel')}>
            {t('statusInfo')}
          </InfoTip>
          {postmortem?.reviewedAt && (
            <span className="text-muted-foreground">
              {t('reviewedBy', {
                name: nameOf(postmortem.reviewedBy),
                time: when.format(postmortem.reviewedAt),
              })}
            </span>
          )}
          {postmortem?.updatedBy && !postmortem.reviewedAt && (
            <span className="text-muted-foreground">
              {t('updatedBy', {
                name: nameOf(postmortem.updatedBy),
                time: when.format(postmortem.updatedAt),
              })}
            </span>
          )}
        </div>
        <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
        <p className="text-lg">{title}</p>
        <p className="text-sm text-muted-foreground">{t('intro')}</p>
        {open && (
          <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
            {t('stillOpen')}
          </p>
        )}
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section
          aria-label={t('title')}
          className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-4"
        >
          <PostmortemEditor
            incidentId={incident.id}
            values={{
              summary: postmortem?.summary ?? '',
              impact: postmortem?.impact ?? '',
              cause: postmortem?.cause ?? '',
              resolution: postmortem?.resolution ?? '',
              actions: postmortem?.actions ?? [],
            }}
            status={status}
            updatedAt={postmortem?.updatedAt.toISOString() ?? null}
            ai={aiState}
            markdown={{
              title: `${t('title')}: ${title}`,
              facts: facts.map((f) => `${f.label}: ${f.value}`),
              timeline: await timelineLines(emergency.timeline, timeZone),
            }}
          />
        </section>

        <aside aria-label={t('facts.title')} className="flex flex-col gap-4">
          <section
            aria-labelledby="facts-title"
            className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
          >
            <h2 id="facts-title" className="font-semibold">
              {t('facts.title')}
            </h2>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
              {facts.map((f) => (
                <div key={f.label} className="contents">
                  <dt className="text-muted-foreground">{f.label}</dt>
                  <dd className="tabular-nums">{f.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section
            aria-labelledby="ai-title"
            className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex items-center gap-1">
              <h2 id="ai-title" className="font-semibold">
                {t('ai.title')}
              </h2>
              <InfoTip label={t('infoLabel', { part: t('ai.title') })} title={t('ai.title')}>
                {t('ai.info')}
              </InfoTip>
            </div>
            <div aria-live="polite" className="flex flex-col gap-1 text-sm">
              {!setting && !draft && (
                <p className="text-muted-foreground">
                  {canManage(org.role) ? (
                    <>
                      {t('ai.offManager')}{' '}
                      <Link href="/settings/ai" className="text-brand underline underline-offset-2">
                        {t('ai.turnOn')}
                      </Link>
                    </>
                  ) : (
                    t('ai.off')
                  )}
                </p>
              )}
              {draft?.status === 'running' && (
                <p className="flex items-center gap-2 text-muted-foreground">
                  <Spinner />
                  {t('ai.running')}
                </p>
              )}
              {filled && (
                <p>
                  {filled.length === 0
                    ? t('ai.filledNone')
                    : t('ai.filled', {
                        parts: filled
                          .filter((p): p is (typeof PARTS)[number] =>
                            (PARTS as readonly string[]).includes(p),
                          )
                          .map((p) => (p === 'actions' ? t('actions.title') : t(`fields.${p}`)))
                          .join(', '),
                      })}
                </p>
              )}
              {reason && (
                <p className="text-error">{t('ai.failed', { reason: ta(`failed.${reason}`) })}</p>
              )}
              {draft && draft.status !== 'running' && (
                <p className="text-xs text-muted-foreground">
                  {t('ai.footer', {
                    model: draft.model,
                    time: when.format(draft.createdAt),
                    cost: usdMicros(draft.costMicros, locale),
                  })}
                </p>
              )}
            </div>
          </section>
        </aside>
      </div>

      <section
        aria-labelledby="timeline-title"
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
      >
        <div className="flex items-center gap-1">
          <h2 id="timeline-title" className="font-semibold">
            {t('timeline')}
          </h2>
          <InfoTip label={t('infoLabel', { part: t('timeline') })} title={t('timeline')}>
            {t('timelineInfo')}
          </InfoTip>
        </div>
        <EmergencyTimeline timeline={emergency.timeline} timeZone={timeZone} />
        <Link
          href={`/p/${slug}/emergencies/${incident.id}`}
          className="self-start text-sm text-brand underline underline-offset-4"
        >
          {t('back')}
        </Link>
      </section>
    </div>
  )
}
