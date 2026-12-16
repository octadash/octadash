import { searchPeople } from '@octadash/db'
import { SearchIcon, UsersIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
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
  const t = await getTranslations('people')
  return { title: `${t('title')} · Octadash` }
}

/** The people of one product, last seen first, searchable by the app's id or a property. */
export default async function PeoplePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ q?: string }>
}) {
  const { slug } = await params
  const q = String((await searchParams).q ?? '').slice(0, 200)
  const { org } = await requireOrg()
  const { db, clickhouse } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) notFound()
  const [t, format] = await Promise.all([getTranslations('people'), getFormatter()])
  const base = `/p/${project.slug}/usage/people`
  const header = (
    <div className="flex flex-col gap-1">
      <Link href={`/p/${project.slug}/usage`} className="text-sm text-muted-foreground">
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
  )

  if (!project.person_profiles) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UsersIcon aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{t('off.title')}</EmptyTitle>
            <EmptyDescription>{t('off.body')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {canManage(org.role) ? (
              <Button asChild>
                <Link href={`/p/${project.slug}/usage/setup#people`}>{t('off.turnOn')}</Link>
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">{t('off.askAdmin')}</p>
            )}
          </EmptyContent>
        </Empty>
      </div>
    )
  }

  const people = await searchPeople(clickhouse, org.id, project.id, q, 100)
  const when = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <div className="flex flex-col gap-6">
      {header}
      <search>
        <form action={base} className="flex max-w-xl items-center gap-2">
          <label htmlFor="people-q" className="sr-only">
            {t('search')}
          </label>
          <Input id="people-q" name="q" defaultValue={q} placeholder={t('searchHint')} />
          <Button type="submit" variant="outline">
            <SearchIcon data-icon="inline-start" aria-hidden />
            {t('search')}
          </Button>
        </form>
      </search>
      {people.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UsersIcon aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{q ? t('none.searchTitle', { q }) : t('none.title')}</EmptyTitle>
            <EmptyDescription>{q ? t('none.searchBody') : t('none.body')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <caption className="sr-only">{t('caption', { product: project.name })}</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.person')}</TableHead>
                  <TableHead>{t('columns.id')}</TableHead>
                  <TableHead>{t('columns.first')}</TableHead>
                  <TableHead>{t('columns.last')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {people.map((p) => (
                  <TableRow key={p.person}>
                    <TableCell>
                      <Link
                        href={`${base}/${p.person}`}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {p.name ?? p.appId ?? t('anonymous', { id: p.person.slice(0, 8) })}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{p.appId ?? t('hidden')}</TableCell>
                    <TableCell>{when(p.firstSeen)}</TableCell>
                    <TableCell>{when(p.lastSeen)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
