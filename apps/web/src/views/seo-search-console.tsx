import type { SearchTopRow, SearchTotals } from '@octadash/db'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { loadSearchConsole } from '@/server/search-console'

/**
 * SEO's "Google Search" card: clicks, impressions, CTR and position of the
 * products' Search Console sites over the last 28 days Google has final
 * numbers for, against the 28 before, with the top queries and pages.
 */
export async function SearchConsoleCard({
  orgId,
  projectIds,
  manager,
}: {
  orgId: string
  projectIds: string[]
  manager: boolean
}) {
  const [t, format, data] = await Promise.all([
    getTranslations('seo.searchConsole'),
    getFormatter(),
    loadSearchConsole(orgId, projectIds).catch(() => null),
  ])
  const summary = data?.summary ?? null
  const day = (value: string) =>
    format.dateTime(new Date(`${value}T12:00:00Z`), { day: 'numeric', month: 'short' })
  const int = (n: number) => format.number(n, { maximumFractionDigits: 0 })
  const pct = (n: number | null) =>
    n === null ? '–' : format.number(n, { style: 'percent', maximumFractionDigits: 1 })
  const pos = (n: number | null) =>
    n === null ? '–' : format.number(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const change = (now: number, before: number) =>
    before > 0
      ? t('vsBefore', {
          change: format.number(now / before - 1, {
            style: 'percent',
            maximumFractionDigits: 0,
            signDisplay: 'exceptZero',
          }),
        })
      : null

  const empty = (text: string, link?: { href: string; label: string }) => (
    <p className="text-sm text-muted-foreground">
      {text}{' '}
      {link && (
        <Link href={link.href} className="text-brand underline-offset-4 hover:underline">
          {link.label}
        </Link>
      )}
    </p>
  )

  const tiles = (now: SearchTotals, before: SearchTotals) => [
    { label: t('clicks'), value: int(now.clicks), change: change(now.clicks, before.clicks) },
    {
      label: t('impressions'),
      value: int(now.impressions),
      change: change(now.impressions, before.impressions),
    },
    { label: t('ctr'), value: pct(now.ctr), change: null },
    {
      label: t('position'),
      value: pos(now.position),
      change:
        now.position !== null && before.position !== null
          ? t('positionBefore', { position: pos(before.position) })
          : null,
    },
  ]

  const top = (title: string, rows: SearchTopRow[], kind: 'query' | 'page') => (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noRows')}</p>
      ) : (
        <Table scrollLabel={title}>
          <TableHeader>
            <TableRow>
              <TableHead>{kind === 'query' ? t('query') : t('page')}</TableHead>
              <TableHead className="text-right">{t('clicks')}</TableHead>
              <TableHead className="text-right">{t('impressions')}</TableHead>
              <TableHead className="text-right">{t('position')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.key}>
                <TableCell className="max-w-72 truncate" title={r.key}>
                  {kind === 'page' ? r.key.replace(/^https?:\/\//, '') : r.key}
                </TableCell>
                <TableCell className="text-right tabular-nums">{int(r.clicks)}</TableCell>
                <TableCell className="text-right tabular-nums">{int(r.impressions)}</TableCell>
                <TableCell className="text-right tabular-nums">{pos(r.position)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1">
          {t('title')}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </CardTitle>
        {summary?.through && summary.from && (
          <CardDescription>
            {t('period', { from: day(summary.from), to: day(summary.through) })}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {!data ? (
          empty(t('failed'))
        ) : !data.connected ? (
          empty(
            t('notConnected'),
            manager ? { href: '/settings/integrations', label: t('connect') } : undefined,
          )
        ) : data.sites.length === 0 ? (
          empty(
            t('noSite'),
            manager ? { href: '/settings/integrations', label: t('pickSite') } : undefined,
          )
        ) : !summary?.through ? (
          empty(t('waiting', { sites: data.sites.map((s) => s.name).join(', ') }))
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {tiles(summary.period, summary.before).map((tile) => (
                <div key={tile.label} className="flex flex-col gap-0.5">
                  <dt className="text-xs text-muted-foreground">{tile.label}</dt>
                  <dd className="font-display text-2xl font-semibold tabular-nums">{tile.value}</dd>
                  {tile.change && <dd className="text-xs text-muted-foreground">{tile.change}</dd>}
                </div>
              ))}
            </dl>
            <div className="grid gap-6 lg:grid-cols-2">
              {top(t('topQueries'), summary.queries, 'query')}
              {top(t('topPages'), summary.pages, 'page')}
            </div>
            <p className="text-xs text-muted-foreground">
              {t('sites', { sites: data.sites.map((s) => s.name).join(', ') })}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
