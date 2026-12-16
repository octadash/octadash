import { personProfile, personTimeline } from '@octadash/db'
import { BugIcon, CreditCardIcon, MousePointerClickIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatMoney } from '@/lib/money'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('people')
  return { title: `${t('person')} · Octadash` }
}

const shown = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))

/** One person of one product: what the app said about them and what happened to them. */
export default async function PersonPage({
  params,
}: {
  params: Promise<{ slug: string; person: string }>
}) {
  const { slug, person } = await params
  const { org } = await requireOrg()
  const { db, clickhouse } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project?.person_profiles) notFound()
  const profile = await personProfile(clickhouse, org.id, project.id, decodeURIComponent(person))
  if (!profile) notFound()
  const [timeline, t, format, locale] = await Promise.all([
    personTimeline(clickhouse, org.id, project.id, { hash: profile.person, appId: profile.appId }),
    getTranslations('people'),
    getFormatter(),
    getLocale(),
  ])
  const when = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' })
  const title = profile.name ?? profile.appId ?? t('anonymous', { id: profile.person.slice(0, 8) })
  const items = timeline.map((entry, n) => ({ ...entry, key: `${entry.kind}-${n}` }))
  const properties = Object.entries(profile.properties).sort(([a], [b]) => a.localeCompare(b))
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href={`/p/${project.slug}/usage/people`} className="text-sm text-muted-foreground">
          ← {t('title')}
        </Link>
        <h1 className="font-display text-3xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">
          {t('seen', { first: when(profile.firstSeen), last: when(profile.lastSeen) })}
        </p>
        <p className="text-xs text-muted-foreground">
          {t('columns.id')}: <span className="font-mono">{profile.appId ?? t('hidden')}</span>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="font-display text-lg font-semibold">{t('properties')}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {properties.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noProperties')}</p>
          ) : (
            <Table>
              <caption className="sr-only">{t('properties')}</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.property')}</TableHead>
                  <TableHead>{t('columns.value')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {properties.map(([key, value]) => (
                  <TableRow key={key}>
                    <TableCell className="font-mono text-xs">{key}</TableCell>
                    <TableCell className="break-all">{shown(value)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="font-display text-lg font-semibold">{t('timeline')}</h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">{t('timelineHint')}</p>
        </CardHeader>
        <CardContent>
          {timeline.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noTimeline')}</p>
          ) : (
            <ol className="flex flex-col divide-y">
              {items.map((item) => (
                <li key={item.key} className="flex items-start gap-3 py-2">
                  {item.kind === 'event' && (
                    <MousePointerClickIcon
                      className="mt-0.5 size-4 text-muted-foreground"
                      aria-hidden
                    />
                  )}
                  {item.kind === 'error' && (
                    <BugIcon className="mt-0.5 size-4 text-destructive" aria-hidden />
                  )}
                  {item.kind === 'payment' && (
                    <CreditCardIcon className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge variant="secondary">{t(`kinds.${item.kind}`)}</Badge>
                      {item.kind === 'event' && (
                        <span className="font-medium">
                          {item.event}
                          {item.path && (
                            <span className="ml-2 text-xs text-muted-foreground">{item.path}</span>
                          )}
                        </span>
                      )}
                      {item.kind === 'error' && (
                        <Link
                          href={`/p/${project.slug}/errors/${item.issueId}`}
                          className="truncate font-medium underline-offset-4 hover:underline"
                        >
                          {item.type || item.message}
                        </Link>
                      )}
                      {item.kind === 'payment' && (
                        <span className="font-medium">
                          {formatMoney(item.amount, item.currency, locale)} · {item.status} ·{' '}
                          {item.gateway}
                        </span>
                      )}
                    </span>
                    {item.kind === 'error' && item.type && item.message && (
                      <span className="truncate text-xs text-muted-foreground">{item.message}</span>
                    )}
                    <time dateTime={item.at} className="text-xs text-muted-foreground">
                      {when(item.at)}
                    </time>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
