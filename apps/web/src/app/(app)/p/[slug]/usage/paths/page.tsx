import { listKeyEvents, usageEvents, userPaths } from '@octadash/db'
import { RouteIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Progress } from '@/components/ui/progress'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('paths')
  return { title: `${t('title')} · Octadash` }
}

const PERIODS = [7, 30, 90] as const
const DAY = 86_400_000

/** User journeys: what people did after (or before) one event, the most taken paths first. */
export default async function PathsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ event?: string; dir?: string; days?: string }>
}) {
  const { slug } = await params
  const search = await searchParams
  const days = PERIODS.find((d) => d === Number(search.days)) ?? 30
  const before = search.dir === 'before'
  const { org } = await requireOrg()
  const { db, clickhouse } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) notFound()
  const now = new Date()
  const scope = {
    orgId: org.id,
    projectIds: [project.id],
    from: new Date(now.getTime() - days * DAY),
    to: now,
  }
  const [t, seen, keys] = await Promise.all([
    getTranslations('paths'),
    usageEvents(clickhouse, scope).catch(() => []),
    listKeyEvents(db, org.id, [project.id]),
  ])
  const events = [...new Set([...keys.map((k) => k.event), ...seen.map((e) => e.event)])]
  const wanted = String(search.event ?? '').slice(0, 200)
  const event = wanted || keys[0]?.event || seen[0]?.event || ''
  const result = event
    ? await userPaths(clickhouse, scope, event, { before }).catch(() => null)
    : null
  const base = `/p/${project.slug}/usage`

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href={base} className="text-sm text-muted-foreground">
          ← {t('back')}
        </Link>
        <h1 className="flex items-center gap-1 font-display text-3xl font-semibold">
          {t('title')}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </h1>
        <p className="text-sm text-muted-foreground">{t('intro', { product: project.name })}</p>
      </div>

      {events.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <RouteIcon aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{t('noEvents.title')}</EmptyTitle>
            <EmptyDescription>{t('noEvents.body')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <form action={`${base}/paths`} className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="paths-dir" className="text-sm font-medium">
                {t('show')}
              </label>
              <NativeSelect id="paths-dir" name="dir" defaultValue={before ? 'before' : 'after'}>
                <NativeSelectOption value="after">{t('after')}</NativeSelectOption>
                <NativeSelectOption value="before">{t('before')}</NativeSelectOption>
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="paths-event" className="text-sm font-medium">
                {t('event')}
              </label>
              <NativeSelect id="paths-event" name="event" defaultValue={event}>
                {events.map((e) => (
                  <NativeSelectOption key={e} value={e}>
                    {e}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="paths-days" className="text-sm font-medium">
                {t('period')}
              </label>
              <NativeSelect id="paths-days" name="days" defaultValue={String(days)}>
                {PERIODS.map((d) => (
                  <NativeSelectOption key={d} value={String(d)}>
                    {t('lastDays', { days: d })}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <Button type="submit" variant="outline">
              {t('apply')}
            </Button>
          </form>

          {!result || result.started === 0 ? (
            <p className="text-sm text-muted-foreground">{t('none', { event, days })}</p>
          ) : (
            <Card>
              <CardContent className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">
                  {t(before ? 'startedBefore' : 'started', { people: result.started, event })}
                </p>
                <ol className="flex flex-col gap-3">
                  {result.paths.map((path) => {
                    const share = Math.round((path.people / result.started) * 100)
                    const steps = path.steps.length > 0 ? path.steps : [t('nothing')]
                    const shown = before ? [...steps].reverse() : steps
                    const chain = before ? [...shown, event] : [event, ...shown]
                    return (
                      <li key={path.steps.join('\u0000') || '-'} className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-1 font-mono text-xs">
                          {chain.map((s, i) => (
                            <span
                              // biome-ignore lint/suspicious/noArrayIndexKey: a path repeats names; place is its identity
                              key={i}
                              className="flex items-center gap-1"
                            >
                              {i > 0 && <span aria-hidden>→</span>}
                              <span
                                className={
                                  s === event && (before ? i === chain.length - 1 : i === 0)
                                    ? 'rounded bg-brand/10 px-1.5 py-0.5 font-semibold'
                                    : 'rounded bg-muted px-1.5 py-0.5'
                                }
                              >
                                {s}
                              </span>
                            </span>
                          ))}
                        </div>
                        <div className="flex items-center gap-2 text-sm">
                          <Progress
                            value={share}
                            className="max-w-xs"
                            aria-label={t('shareOf', { people: path.people })}
                          />
                          <span className="tabular-nums">
                            {t('people', { people: path.people, share })}
                          </span>
                        </div>
                      </li>
                    )
                  })}
                </ol>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  )
}
