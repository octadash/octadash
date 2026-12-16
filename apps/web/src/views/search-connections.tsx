import { listOrgApps } from '@octadash/db'
import { SearchIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { SearchConsoleConnectDialog } from '@/components/search-console-connect-dialog'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'
import { searchConsoleConnections } from '@/server/search-console'
import { searchConsoleConnectProps } from './search-console-connection'

/**
 * Settings › Integrations, "Search": each Google Search Console account, how
 * it reads, its sites and how many have a product, and the button to connect.
 */
export async function SearchConnections({ orgId, manager }: { orgId: string; manager: boolean }) {
  const { db } = services()
  const [t, format, accounts, sites, connect] = await Promise.all([
    getTranslations('searchConsole'),
    getFormatter(),
    searchConsoleConnections(orgId),
    listOrgApps(db, orgId),
    searchConsoleConnectProps(),
  ])
  const now = new Date()
  const rows = accounts.map((c) => {
    const mine = sites.filter((s) => s.connectionId === c.id && !s.goneAt)
    const owned = mine.filter((s) => s.projectId)
    return {
      id: c.id,
      name: c.name,
      email: c.key_hint,
      failing: c.status === 'failing',
      state:
        c.status === 'failing'
          ? t('failing')
          : c.synced_at
            ? t('read', { time: format.relativeTime(c.synced_at, now) })
            : t('importing'),
      sites: t('sitesCount', {
        count: mine.length,
        owned: owned.length,
        products: new Set(owned.map((s) => s.projectId)).size,
      }),
    }
  })
  return (
    <section className="flex flex-col gap-3" aria-labelledby="search-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 id="search-title" className="font-display text-lg font-semibold">
            {t('sectionTitle')}
          </h2>
          <p className="inline-flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
            {t('sectionIntro')}
            <InfoTip label={t('infoLabel')} title={t('sectionTitle')}>
              {t('pageInfo')}
            </InfoTip>
          </p>
        </div>
        {manager && (
          <SearchConsoleConnectDialog
            {...connect}
            variant={rows.length > 0 ? 'outline' : 'default'}
          />
        )}
      </div>
      {rows.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
          <SearchIcon aria-hidden className="size-4 shrink-0" />
          {t('sectionEmpty')}
        </p>
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Table scrollLabel={t('sectionTitle')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.account')}</TableHead>
                <TableHead>{t('columns.state')}</TableHead>
                <TableHead>{t('columns.sites')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Link
                      href={`/settings/integrations/${r.id}`}
                      className="font-medium text-brand underline-offset-4 hover:underline"
                    >
                      {r.name}
                    </Link>
                    <Badge variant="secondary" className="ml-2 font-mono wrap-anywhere">
                      {r.email}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">
                    <span className={r.failing ? 'font-medium text-error' : undefined}>
                      {r.state}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm whitespace-normal">{r.sites}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
