import { listConnections, listProductApps } from '@octadash/db'
import { storePlatform } from '@octadash/integrations'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { cn } from '@/lib/utils'
import { services } from '@/server/context'

/**
 * "Site" and "App Store" on top of a product's Traffic: people who came to
 * its pages, and people who found it in the app store. Shown once the
 * organization has an app store account or the product has an app.
 */
export async function TrafficTabs({
  orgId,
  projectId,
  slug,
  current,
}: {
  orgId: string
  projectId: string
  slug: string
  current: 'site' | 'store'
}) {
  const { db } = services()
  const [t, apps, connections] = await Promise.all([
    getTranslations('storeArea.tabs'),
    listProductApps(db, orgId, [projectId]),
    current === 'store' ? Promise.resolve([]) : listConnections(db, orgId),
  ])
  if (
    current === 'site' &&
    apps.length === 0 &&
    !connections.some((c) => storePlatform(c.integration))
  )
    return null
  const tabs = [
    { id: 'site', href: `/p/${slug}/traffic` },
    { id: 'store', href: `/p/${slug}/traffic/store` },
  ] as const
  return (
    <nav aria-label={t('label')} className="flex gap-1 border-b border-border">
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === current ? 'page' : undefined}
          className={cn(
            '-mb-px border-b-2 px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground',
            tab.id === current ? 'border-brand font-medium text-foreground' : 'border-transparent',
          )}
        >
          {t(tab.id)}
        </Link>
      ))}
    </nav>
  )
}
