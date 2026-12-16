import { listGroups, listProjects, listStatusPages } from '@octadash/db'
import { ChevronRightIcon, GlobeIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { SettingsHeader } from '@/components/settings-page'
import { NewStatusPageDialog } from '@/components/status-page-forms'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { services } from '@/server/context'
import { canManage, requireWholeOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('statusPages')
  return { title: t('title') }
}

/**
 * Settings › Status pages: one public page per product or group, what each
 * covers, where it lives and whether it is public. Managers create them;
 * every member can write incidents on them.
 */
export default async function StatusPagesPage() {
  const { org } = await requireWholeOrg()
  const { db, env } = services()
  const [pages, products, groups, t] = await Promise.all([
    listStatusPages(db, org.id),
    listProjects(db, org.id),
    listGroups(db, org.id),
    getTranslations('statusPages'),
  ])
  const manager = canManage(org.role)
  const base = env.OCTADASH_URL.replace(/\/+$/, '')

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader
        title={t('title')}
        intro={t('intro')}
        action={
          manager && products.length > 0 ? (
            <NewStatusPageDialog
              products={products.map((p) => ({ id: p.id, name: p.name }))}
              groups={groups.map((g) => ({ id: g.id, name: g.name }))}
            />
          ) : undefined
        }
      />

      {pages.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <GlobeIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>
              {products.length === 0 ? t('emptyNoProducts') : t('emptyBody')}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
          {pages.map((page) => (
            <li key={page.id}>
              <Link
                href={`/settings/status-pages/${page.id}`}
                className="flex items-center gap-3 px-4 py-3 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {page.title}
                    <Badge variant={page.published ? 'ok' : 'secondary'}>
                      {page.published ? t('isPublished') : t('isDraft')}
                    </Badge>
                    {(page.open_incidents ?? 0) > 0 && (
                      <Badge variant="warn">
                        {t('openCount', { count: page.open_incidents ?? 0 })}
                      </Badge>
                    )}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {page.project_name
                      ? t('coversProduct', { name: page.project_name })
                      : t('coversGroup', { name: page.group_name ?? '' })}
                    {' · '}
                    {t('componentCount', { count: page.components ?? 0 })}
                    {' · '}
                    {page.domain ?? `${base}/status/${page.slug}`}
                  </span>
                </div>
                <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
