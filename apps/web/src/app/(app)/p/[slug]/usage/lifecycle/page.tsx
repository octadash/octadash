import type { PersonSummary } from '@octadash/db'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'
import { loadLifecycle } from '@/server/lifecycle'
import { canManage, requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('lifecycle')
  return { title: `${t('title')} · Octadash` }
}

const PERIODS = [7, 30, 90] as const

/** Activation, key event adoption, and people going inactive or coming back, for one product. */
export default async function LifecyclePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ days?: string }>
}) {
  const { slug } = await params
  const asked = Number((await searchParams).days)
  const days = PERIODS.find((d) => d === asked) ?? 30
  const { org } = await requireOrg()
  const { db } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) notFound()
  const [t, data, format] = await Promise.all([
    getTranslations('lifecycle'),
    loadLifecycle(org.id, project, days),
    getFormatter(),
  ])
  const base = `/p/${project.slug}/usage`
  const setup = `${base}/setup#activation`
  const manager = canManage(org.role)
  const rate = data.activation?.signedUp
    ? Math.round((data.activation.activated / data.activation.signedUp) * 100)
    : null
  const median = data.activation?.medianSeconds ?? null
  const took =
    median === null
      ? null
      : median < 3600
        ? t('minutes', { n: Math.max(1, Math.round(median / 60)) })
        : median < 86_400
          ? t('hours', { n: Math.round(median / 3600) })
          : t('daysCount', { n: Math.round(median / 86_400) })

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
        <p className="text-sm text-muted-foreground">
          {t('intro', { product: project.name, days })}
        </p>
      </div>

      <nav aria-label={t('period')} className="flex gap-2">
        {PERIODS.map((d) => (
          <Button key={d} asChild size="sm" variant={d === days ? 'default' : 'outline'}>
            <Link
              href={`${base}/lifecycle?days=${d}`}
              aria-current={d === days ? 'page' : undefined}
            >
              {t('lastDays', { days: d })}
            </Link>
          </Button>
        ))}
      </nav>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
                {t('activation.title')}
                <InfoTip label={t('activation.infoLabel')} title={t('activation.title')}>
                  {t('activation.info')}
                </InfoTip>
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {!data.activationEvent ? (
              <>
                <p className="text-sm text-muted-foreground">{t('activation.none')}</p>
                {manager && (
                  <Button asChild size="sm" className="self-start">
                    <Link href={setup}>{t('activation.choose')}</Link>
                  </Button>
                )}
              </>
            ) : !data.activation?.signedUp ? (
              <p className="text-sm text-muted-foreground">
                {t('activation.noSignups', { event: data.activationEvent })}
              </p>
            ) : (
              <>
                <p className="font-display text-3xl font-semibold tabular-nums">{rate}%</p>
                <p className="text-sm text-muted-foreground">
                  {t('activation.summary', {
                    activated: data.activation.activated,
                    signedUp: data.activation.signedUp,
                    event: data.activationEvent,
                  })}
                </p>
                <p className="text-sm">
                  {took ? t('activation.median', { took }) : t('activation.noMedian')}
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
                {t('moves.title')}
                <InfoTip label={t('moves.infoLabel')} title={t('moves.title')}>
                  {t('moves.info', { days: data.inactiveDays })}
                </InfoTip>
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-4">
            <div>
              <p className="font-display text-3xl font-semibold tabular-nums">
                {data.lifecycle.wentInactive}
              </p>
              <p className="text-sm text-muted-foreground">
                {t('moves.inactive', { days: data.inactiveDays })}
              </p>
            </div>
            <div>
              <p className="font-display text-3xl font-semibold tabular-nums">
                {data.lifecycle.reactivated}
              </p>
              <p className="text-sm text-muted-foreground">{t('moves.reactivated')}</p>
            </div>
            {manager && (
              <Link href={setup} className="col-span-2 text-sm underline-offset-4 hover:underline">
                {t('moves.change')}
              </Link>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
              {t('stickiness.title')}
              <InfoTip label={t('stickiness.infoLabel')} title={t('stickiness.title')}>
                {t('stickiness.info')}
              </InfoTip>
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {data.stickiness.monthly === 0 ? (
            <p className="text-sm text-muted-foreground">{t('stickiness.none')}</p>
          ) : (
            <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
              {[
                {
                  key: 'dauMau',
                  value: `${Math.round((data.stickiness.daily / data.stickiness.monthly) * 100)}%`,
                },
                {
                  key: 'wauMau',
                  value: `${Math.round((data.stickiness.weekly / data.stickiness.monthly) * 100)}%`,
                },
                {
                  key: 'daily',
                  value: format.number(data.stickiness.daily, { maximumFractionDigits: 1 }),
                },
                { key: 'period', value: String(data.stickiness.monthly) },
              ].map((item) => (
                <div key={item.key} className="flex flex-col-reverse gap-1">
                  <dt className="text-sm text-muted-foreground">
                    {t(`stickiness.${item.key}`, { days })}
                  </dt>
                  <dd className="font-display text-3xl font-semibold tabular-nums">{item.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
              {t('adoption.title')}
              <InfoTip label={t('adoption.infoLabel')} title={t('adoption.title')}>
                {t('adoption.info')}
              </InfoTip>
            </h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('adoption.active', { people: data.active })}
          </p>
        </CardHeader>
        <CardContent>
          {data.adoption.length === 0 ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-muted-foreground">{t('adoption.none')}</p>
              {manager && (
                <Button asChild size="sm" variant="outline" className="self-start">
                  <Link href={`${base}/setup`}>{t('adoption.choose')}</Link>
                </Button>
              )}
            </div>
          ) : (
            <Table>
              <caption className="sr-only">
                {t('adoption.caption', { product: project.name })}
              </caption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('adoption.event')}</TableHead>
                  <TableHead className="text-right">{t('adoption.people')}</TableHead>
                  <TableHead className="w-1/3">{t('adoption.share')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.adoption.map((a) => (
                  <TableRow key={a.event}>
                    <TableCell className="font-mono text-xs">{a.event}</TableCell>
                    <TableCell className="text-right tabular-nums">{a.people}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Progress
                          value={a.percent}
                          aria-label={t('adoption.shareOf', { event: a.event })}
                        />
                        <span className="w-10 text-right tabular-nums">{a.percent}%</span>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {project.person_profiles ? (
        <div className="grid gap-4 md:grid-cols-2">
          <PeopleList
            title={t('people.inactive')}
            empty={t('people.noneInactive')}
            people={data.inactivePeople}
            base={`${base}/people`}
            anonymous={(id) => t('people.anonymous', { id })}
          />
          <PeopleList
            title={t('people.reactivated')}
            empty={t('people.noneReactivated')}
            people={data.reactivatedPeople}
            base={`${base}/people`}
            anonymous={(id) => t('people.anonymous', { id })}
          />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t('people.off')}{' '}
          {manager && (
            <Link href={`${base}/setup#people`} className="underline underline-offset-4">
              {t('people.turnOn')}
            </Link>
          )}
        </p>
      )}
    </div>
  )
}

function PeopleList({
  title,
  empty,
  people,
  base,
  anonymous,
}: {
  title: string
  empty: string
  people: PersonSummary[]
  base: string
  anonymous: (id: string) => string
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="font-display text-lg font-semibold">{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {people.length === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {people.map((p) => (
              <li key={p.person}>
                <Link href={`${base}/${p.person}`} className="underline-offset-4 hover:underline">
                  {p.name ?? p.appId ?? anonymous(p.person.slice(0, 8))}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
