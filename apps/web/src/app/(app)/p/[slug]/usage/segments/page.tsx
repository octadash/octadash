import { listSegments, type SegmentRule, segmentSize, usageEvents } from '@octadash/db'
import { UsersIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { SegmentDialog } from '@/components/segment-dialog'
import { Card, CardContent } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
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
  const t = await getTranslations('segments')
  return { title: `${t('title')} · Octadash` }
}

/** The segments of one product: a list, how many people each holds now, and a "New segment" dialog. */
export default async function SegmentsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const { org } = await requireOrg()
  const { db, clickhouse } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) notFound()
  const now = new Date()
  const [t, segments, seen] = await Promise.all([
    getTranslations('segments'),
    listSegments(db, org.id, [project.id]),
    usageEvents(clickhouse, {
      orgId: org.id,
      projectIds: [project.id],
      from: new Date(now.getTime() - 30 * 86_400_000),
      to: now,
    }).catch(() => []),
  ])
  const sizes = await Promise.all(
    segments.map((s) =>
      segmentSize(clickhouse, org.id, { ...s.rule, projectId: project.id }, now).catch(() => null),
    ),
  )
  const events = seen.map((e) => e.event)
  const base = `/p/${project.slug}/usage`
  const describe = (rule: SegmentRule) =>
    rule.kind === 'did'
      ? t('rules.did', { event: rule.event, times: rule.times, days: rule.days })
      : rule.kind === 'did_not'
        ? t('rules.did_not', { event: rule.event, days: rule.days })
        : rule.op === 'set'
          ? t('rules.set', { property: rule.property })
          : t(`rules.${rule.op}`, { property: rule.property, value: rule.value })
  const dialog = (
    <SegmentDialog slug={project.slug} events={events} profiles={project.person_profiles} />
  )

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href={base} className="text-sm text-muted-foreground">
          ← {t('back')}
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="flex items-center gap-1 font-display text-3xl font-semibold">
            {t('title')}
            <InfoTip label={t('infoLabel')} title={t('title')}>
              {t('info')}
            </InfoTip>
          </h1>
          {segments.length > 0 && dialog}
        </div>
        <p className="text-sm text-muted-foreground">{t('intro', { product: project.name })}</p>
      </div>

      {segments.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UsersIcon aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{t('empty.title')}</EmptyTitle>
            <EmptyDescription>{t('empty.body')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>{dialog}</EmptyContent>
        </Empty>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <caption className="sr-only">{t('caption', { product: project.name })}</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.name')}</TableHead>
                  <TableHead>{t('columns.rule')}</TableHead>
                  <TableHead className="text-right">{t('columns.people')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {segments.map((s, i) => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <Link
                        href={`${base}?segment=${s.id}`}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {s.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{describe(s.rule)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {sizes[i] ?? t('unknown')}
                    </TableCell>
                    <TableCell className="text-right">
                      <SegmentDialog
                        slug={project.slug}
                        events={events}
                        profiles={project.person_profiles}
                        segment={s}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {!project.person_profiles && (
        <p className="text-sm text-muted-foreground">
          {t('profilesOff')}{' '}
          {canManage(org.role) && (
            <Link href={`${base}/setup#people`} className="underline underline-offset-4">
              {t('profilesTurnOn')}
            </Link>
          )}
        </p>
      )}
    </div>
  )
}
