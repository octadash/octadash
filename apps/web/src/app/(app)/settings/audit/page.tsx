import {
  AUDIT_ITEMS,
  type AuditItem,
  auditActors,
  isAuditItem,
  listAudit,
  listProjects,
} from '@octadash/db'
import { DownloadIcon, HistoryIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
import { requireManager, requireWholeOrg } from '@/server/session'

const isDay = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A value of a change's detail, short enough for one line. */
function shown(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

/**
 * Settings › Audit log: who changed what in the organization, from the panel,
 * an AI app or the API. Owners and admins only. The filters are a plain GET
 * form, so the address keeps them and the page works without scripts; the
 * download reads the same filters from /api/v1/export/audit.
 */
export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const [{ org }, t, format, query] = await Promise.all([
    requireManager(),
    getTranslations('audit'),
    getFormatter(),
    searchParams,
  ])
  await requireWholeOrg()
  const { db } = services()
  const [products, actors] = await Promise.all([listProjects(db, org.id), auditActors(db, org.id)])
  const item: AuditItem | null = query.item && isAuditItem(query.item) ? query.item : null
  const who = query.who && UUID.test(query.who) ? query.who : null
  const product = products.find((p) => p.slug === query.product) ?? null
  const from = isDay(query.from) ? query.from : null
  const to = isDay(query.to) ? query.to : null
  const before = query.before && UUID.test(query.before) ? query.before : null
  const { entries, next } = await listAudit(db, org.id, {
    item,
    actorId: who,
    projectId: product?.id ?? null,
    from: from ? new Date(`${from}T00:00:00Z`) : null,
    to: to ? new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000) : null,
    before,
    limit: 50,
  })
  const filters = new URLSearchParams()
  if (item) filters.set('item', item)
  if (who) filters.set('who', who)
  if (product) filters.set('product', product.slug)
  if (from) filters.set('from', from)
  if (to) filters.set('to', to)
  const filtered = filters.size > 0
  const olderHref = next
    ? `/settings/audit?${new URLSearchParams([...filters, ['before', next]])}`
    : null
  // The download covers the filters' days, or the last year when none is set.
  const exportQuery = new URLSearchParams(filters)
  if (!from) {
    exportQuery.set('from', new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10))
  }
  const nameOf = new Map(products.map((p) => [p.id, p.name]))

  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <SettingsHeader title={t('title')} intro={t('intro')} />

      <form
        method="get"
        action="/settings/audit"
        className="flex flex-wrap items-end gap-3"
        aria-label={t('filters')}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-who">{t('who')}</Label>
          <NativeSelect id="audit-who" name="who" defaultValue={who ?? ''}>
            <NativeSelectOption value="">{t('everyone')}</NativeSelectOption>
            {actors.map((a) => (
              <NativeSelectOption key={a.actor_id ?? ''} value={a.actor_id ?? ''}>
                {a.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-item" className="flex items-center gap-1">
            {t('item')}
            <InfoTip label={t('itemInfoLabel')} title={t('item')}>
              {t('itemInfo')}
            </InfoTip>
          </Label>
          <NativeSelect id="audit-item" name="item" defaultValue={item ?? ''}>
            <NativeSelectOption value="">{t('everything')}</NativeSelectOption>
            {AUDIT_ITEMS.map((i) => (
              <NativeSelectOption key={i} value={i}>
                {t(`items.${i}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-product">{t('product')}</Label>
          <NativeSelect id="audit-product" name="product" defaultValue={product?.slug ?? ''}>
            <NativeSelectOption value="">{t('allProducts')}</NativeSelectOption>
            {products.map((p) => (
              <NativeSelectOption key={p.id} value={p.slug}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-from">{t('from')}</Label>
          <Input id="audit-from" name="from" type="date" defaultValue={from ?? ''} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="audit-to">{t('to')}</Label>
          <Input id="audit-to" name="to" type="date" defaultValue={to ?? ''} />
        </div>
        <Button type="submit" variant="secondary">
          {t('apply')}
        </Button>
        {filtered && (
          <Button asChild variant="ghost">
            <Link href="/settings/audit">{t('clear')}</Link>
          </Button>
        )}
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">{t('download')}</span>
        <Button asChild variant="outline" size="sm">
          <a
            href={`/api/v1/export/audit?${new URLSearchParams([...exportQuery, ['format', 'csv']])}`}
          >
            <DownloadIcon aria-hidden />
            CSV
          </a>
        </Button>
        <Button asChild variant="outline" size="sm">
          <a
            href={`/api/v1/export/audit?${new URLSearchParams([...exportQuery, ['format', 'ndjson']])}`}
          >
            <DownloadIcon aria-hidden />
            NDJSON
          </a>
        </Button>
        <span className="text-xs text-muted-foreground">
          {from ? t('downloadFiltered') : t('downloadYear')}
        </span>
      </div>

      {entries.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HistoryIcon aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{filtered || before ? t('noneFiltered') : t('emptyTitle')}</EmptyTitle>
            <EmptyDescription>
              {filtered || before ? t('noneFilteredBody') : t('emptyBody')}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <caption className="sr-only">{t('caption')}</caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('when')}</TableHead>
                <TableHead scope="col">{t('who')}</TableHead>
                <TableHead scope="col">{t('item')}</TableHead>
                <TableHead scope="col">{t('action')}</TableHead>
                <TableHead scope="col">{t('name')}</TableHead>
                <TableHead scope="col">{t('product')}</TableHead>
                <TableHead scope="col">{t('details')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((e) => {
                const details = Object.entries(e.detail)
                return (
                  <TableRow key={e.id} className="align-top">
                    <TableCell className="whitespace-nowrap tabular-nums">
                      <time dateTime={e.at.toISOString()}>
                        {format.dateTime(e.at, { dateStyle: 'medium', timeStyle: 'short' })}
                      </time>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>{e.actorName}</span>
                        {e.via !== 'panel' && (
                          <Badge
                            variant="outline"
                            title={t(`viaInfo.${e.via === 'api' ? 'api' : 'mcp'}`)}
                          >
                            {t(`via.${e.via === 'api' ? 'api' : 'mcp'}`)}
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>{isAuditItem(e.item) ? t(`items.${e.item}`) : e.item}</TableCell>
                    <TableCell>{e.verb ? t(`verbs.${e.verb}`) : e.action}</TableCell>
                    <TableCell className="max-w-64 break-words">{e.targetName ?? '—'}</TableCell>
                    <TableCell>
                      {e.projectId ? (nameOf.get(e.projectId) ?? t('deletedProduct')) : '—'}
                    </TableCell>
                    <TableCell className="max-w-80">
                      {details.length === 0 ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <details>
                          <summary className="cursor-pointer text-sm text-brand">
                            {t('showDetails', { count: details.length })}
                          </summary>
                          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                            <dt className="text-muted-foreground">{t('actionName')}</dt>
                            <dd className="font-mono break-all">{e.action}</dd>
                            {details.map(([key, value]) => (
                              <div key={key} className="contents">
                                <dt className="text-muted-foreground">{key}</dt>
                                <dd className="font-mono break-all">{shown(value)}</dd>
                              </div>
                            ))}
                          </dl>
                        </details>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {(olderHref || before) && (
        <nav className="flex gap-2" aria-label={t('pages')}>
          {before && (
            <Button asChild variant="outline" size="sm">
              <Link href={`/settings/audit${filters.size ? `?${filters}` : ''}`}>
                {t('newest')}
              </Link>
            </Button>
          )}
          {olderHref && (
            <Button asChild variant="outline" size="sm">
              <Link href={olderHref}>{t('older')}</Link>
            </Button>
          )}
        </nav>
      )}
    </div>
  )
}
