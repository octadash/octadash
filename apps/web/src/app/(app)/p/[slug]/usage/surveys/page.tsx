import {
  csatOf,
  listSegments,
  listSurveys,
  npsByWeek,
  npsOf,
  type Survey,
  type SurveyStats,
  surveyResults,
} from '@octadash/db'
import { MessageSquareHeartIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { NpsWeekChart } from '@/components/nps-week-chart'
import { SurveyActiveSwitch, SurveyDialog } from '@/components/survey-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('surveys')
  return { title: `${t('title')} · Octadash` }
}

const PERIODS = [30, 90, 365] as const
const DAY = 86_400_000

/**
 * In-app surveys of one product: NPS, CSAT, multiple choice and the feedback
 * button, each with its results in the period (NPS by week too, the options
 * of a multiple choice by count), and the latest comments people wrote.
 */
export default async function SurveysPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ days?: string }>
}) {
  const { slug } = await params
  const search = await searchParams
  const days = PERIODS.find((d) => d === Number(search.days)) ?? 30
  const { org } = await requireOrg()
  const { db, clickhouse } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) notFound()
  const manager = canManage(org.role)
  const [surveys, segments] = await Promise.all([
    listSurveys(db, org.id, [project.id]),
    listSegments(db, org.id, [project.id]),
  ])
  const now = new Date()
  const scope = {
    orgId: org.id,
    projectIds: [project.id],
    surveyIds: surveys.map((s) => s.id),
    choiceIds: surveys.filter((s) => s.kind === 'choice').map((s) => s.id),
    from: new Date(now.getTime() - days * DAY),
    to: now,
  }
  const npsIds = surveys.filter((s) => s.kind === 'nps').map((s) => s.id)
  const [t, format, locale, results, weeks] = await Promise.all([
    getTranslations('surveys'),
    getFormatter(),
    getLocale(),
    surveyResults(clickhouse, scope).catch(() => null),
    npsByWeek(clickhouse, { ...scope, surveyIds: npsIds }).catch(() => []),
  ])
  const segmentName = new Map(segments.map((s) => [s.id, s.name]))
  const segmentChoices = segments.map((s) => ({ id: s.id, name: s.name }))
  const base = `/p/${project.slug}/usage`
  const number = (n: number) => format.number(n)
  const byId = new Map(surveys.map((s) => [s.id, s]))
  const statsOf = (id: string): SurveyStats =>
    results?.stats.find((s) => s.surveyId === id) ?? {
      surveyId: id,
      shown: 0,
      dismissed: 0,
      sent: 0,
      scores: {},
      options: {},
    }

  const figures = (survey: Survey) => {
    const stats = statsOf(survey.id)
    const rate = stats.shown > 0 ? Math.round((stats.sent / stats.shown) * 100) : null
    const items: [string, string][] = []
    if (survey.kind === 'nps') {
      const nps = npsOf(stats.scores)
      items.push([t('figures.nps'), nps.nps === null ? '–' : number(nps.nps)])
      items.push([t('figures.answers'), number(nps.answers)])
    } else if (survey.kind === 'csat') {
      const csat = csatOf(stats.scores)
      items.push([
        t('figures.average'),
        csat.average === null ? '–' : format.number(csat.average, { maximumFractionDigits: 2 }),
      ])
      items.push([
        t('figures.satisfied'),
        csat.satisfied === null ? '–' : `${number(csat.satisfied)}%`,
      ])
      items.push([t('figures.answers'), number(csat.answers)])
    } else if (survey.kind === 'choice') {
      items.push([t('figures.answers'), number(stats.sent)])
    } else {
      items.push([t('figures.messages'), number(stats.sent)])
    }
    items.push([t('figures.shown'), number(stats.shown)])
    if (survey.kind !== 'feedback')
      items.push([t('figures.rate'), rate === null ? '–' : `${rate}%`])
    return items
  }

  /** Where and to whom a survey shows, after how it is asked. */
  const rules = (survey: Survey) => {
    const parts = [
      survey.kind === 'feedback' ? t('rule.feedback') : t('rule.score', { days: survey.afterDays }),
    ]
    if (survey.page) parts.push(t('rule.page', { page: survey.page }))
    if (survey.segmentId) {
      const name = segmentName.get(survey.segmentId)
      parts.push(name ? t('rule.segment', { segment: name }) : t('rule.segmentGone'))
    }
    return parts.join(' ')
  }

  /** The answers of a multiple choice, in the order of its options, then any other. */
  const optionRows = (survey: Survey) => {
    const counts = statsOf(survey.id).options
    const names = [
      ...survey.options,
      ...Object.keys(counts).filter((o) => !survey.options.includes(o)),
    ]
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    return names.map((name) => {
      const count = counts[name] ?? 0
      return { name, count, share: total > 0 ? Math.round((count / total) * 100) : 0 }
    })
  }

  /** NPS by week of one survey, oldest first. */
  const weekly = (survey: Survey) =>
    weeks
      .filter((w) => w.surveyId === survey.id)
      .map((w) => {
        const summary = npsOf(w.scores)
        return { week: w.week.toISOString(), nps: summary.nps ?? 0, answers: summary.answers }
      })
      .filter((w) => w.answers > 0)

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

      {surveys.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessageSquareHeartIcon aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{t('empty.title')}</EmptyTitle>
            <EmptyDescription>{manager ? t('empty.body') : t('empty.bodyViewer')}</EmptyDescription>
          </EmptyHeader>
          {manager && <SurveyDialog slug={project.slug} segments={segmentChoices} />}
        </Empty>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <form action={`${base}/surveys`} className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="surveys-days" className="text-sm font-medium">
                  {t('period')}
                </label>
                <NativeSelect id="surveys-days" name="days" defaultValue={String(days)}>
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
            {manager && (
              <div className="ml-auto">
                <SurveyDialog slug={project.slug} segments={segmentChoices} />
              </div>
            )}
          </div>
          {!results && <p className="text-sm text-muted-foreground">{t('unavailable')}</p>}

          {surveys.map((survey) => {
            const titleId = `survey-${survey.id}`
            return (
              <Card key={survey.id} aria-labelledby={titleId}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{t(`kinds.${survey.kind}`)}</Badge>
                      <Badge variant={survey.active ? 'default' : 'secondary'}>
                        {survey.active ? t('state.on') : t('state.off')}
                      </Badge>
                    </div>
                    <h2 id={titleId} className="text-base font-semibold break-words">
                      {survey.question}
                    </h2>
                    <CardDescription>{rules(survey)}</CardDescription>
                  </div>
                  {manager && (
                    <div className="flex items-center gap-2">
                      <SurveyActiveSwitch slug={project.slug} survey={survey} disabled={!manager} />
                      <SurveyDialog slug={project.slug} survey={survey} segments={segmentChoices} />
                    </div>
                  )}
                </CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {figures(survey).map(([label, value]) => (
                      <div key={label} className="flex flex-col gap-1">
                        <dt className="text-sm text-muted-foreground">{label}</dt>
                        <dd className="font-display text-2xl font-semibold tabular-nums">
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {survey.kind === 'choice' && (
                    <section className="mt-5 flex flex-col gap-2" aria-labelledby={`${titleId}-o`}>
                      <h3 id={`${titleId}-o`} className="text-sm font-medium">
                        {t('figures.options')}
                      </h3>
                      <ul className="flex flex-col gap-2">
                        {optionRows(survey).map((row) => (
                          <li key={row.name} className="flex flex-col gap-1">
                            <div className="flex justify-between gap-3 text-sm">
                              <span className="break-words">{row.name}</span>
                              <span className="shrink-0 tabular-nums text-muted-foreground">
                                {t('optionShare', { count: row.count, share: row.share })}
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-muted" aria-hidden>
                              <div
                                className="h-2 rounded-full bg-brand"
                                style={{ width: `${row.share}%` }}
                              />
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {survey.kind === 'nps' &&
                    (() => {
                      const points = weekly(survey)
                      return (
                        <section
                          className="mt-5 flex flex-col gap-2"
                          aria-labelledby={`${titleId}-w`}
                        >
                          <h3 id={`${titleId}-w`} className="text-sm font-medium">
                            {t('weekly.title')}
                          </h3>
                          {points.length < 2 ? (
                            <p className="text-sm text-muted-foreground">{t('weekly.few')}</p>
                          ) : (
                            <>
                              <NpsWeekChart
                                points={points}
                                label={t('weekly.nps')}
                                locale={locale}
                              />
                              <Table className="sr-only">
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>{t('weekly.week')}</TableHead>
                                    <TableHead>{t('weekly.nps')}</TableHead>
                                    <TableHead>{t('weekly.answers')}</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {points.map((p) => (
                                    <TableRow key={p.week}>
                                      <TableCell>
                                        {format.dateTime(new Date(p.week), {
                                          dateStyle: 'medium',
                                          timeZone: 'UTC',
                                        })}
                                      </TableCell>
                                      <TableCell>{number(p.nps)}</TableCell>
                                      <TableCell>{number(p.answers)}</TableCell>
                                    </TableRow>
                                  ))}
                                </TableBody>
                              </Table>
                            </>
                          )}
                        </section>
                      )
                    })()}
                </CardContent>
              </Card>
            )
          })}
          <p className="-mt-3 text-xs text-muted-foreground">{t('figuresNote', { days })}</p>

          <Card aria-labelledby="surveys-comments-title">
            <CardHeader>
              <h2 id="surveys-comments-title" className="text-base font-semibold">
                {t('comments.title')}
              </h2>
              <CardDescription>{t('comments.body')}</CardDescription>
            </CardHeader>
            <CardContent>
              {!results || results.comments.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('comments.empty', { days })}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('comments.when')}</TableHead>
                      <TableHead>{t('comments.text')}</TableHead>
                      <TableHead className="text-right">{t('comments.score')}</TableHead>
                      <TableHead>{t('comments.page')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {results.comments.map((c) => (
                      <TableRow key={`${c.surveyId}${c.at.toISOString()}${c.text.slice(0, 20)}`}>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {format.dateTime(c.at, { dateStyle: 'short', timeStyle: 'short' })}
                        </TableCell>
                        <TableCell className="max-w-96 whitespace-normal">
                          <span className="flex flex-col gap-0.5">
                            <span className="break-words">{c.text}</span>
                            <span className="truncate text-xs text-muted-foreground">
                              {byId.get(c.surveyId)?.question ?? t('comments.deleted')}
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {c.score === null ? '–' : number(c.score)}
                        </TableCell>
                        <TableCell className="max-w-56 truncate font-mono text-xs">
                          {c.path || '/'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground">{t('install')}</p>
        </>
      )}
    </div>
  )
}
