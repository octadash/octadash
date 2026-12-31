import { listConnections, listProductApps } from '@octadash/db'
import { googlePlay, storePlatform } from '@octadash/integrations'
import { getTranslations } from 'next-intl/server'
import { PeriodLink } from '@/components/period-link'
import { cn } from '@/lib/utils'
import { services } from '@/server/context'

type Tab = 'site' | 'store' | 'play'

/**
 * "Site", "App Store" and "Google Play" on top of a product's Traffic:
 * people who came to its pages, and people who found it in each app store.
 * A store's tab shows once the organization has an account of that store or
 * the product has an app there; the page being seen always has its tab.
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
  current: Tab
}) {
  const { db } = services()
  const [t, apps, connections] = await Promise.all([
    getTranslations('storeArea.tabs'),
    listProductApps(db, orgId, [projectId]),
    listConnections(db, orgId),
  ])
  const kindOf = new Map(connections.map((c) => [c.id, c.integration]))
  const has = (tab: Exclude<Tab, 'site'>) => {
    const isKind = (integration: string | undefined) =>
      tab === 'play'
        ? integration === googlePlay.id
        : Boolean(integration && storePlatform(integration))
    return (
      current === tab ||
      connections.some((c) => isKind(c.integration)) ||
      apps.some((a) => isKind(kindOf.get(a.connectionId)))
    )
  }
  const tabs = [
    { id: 'site' as const, href: `/p/${slug}/traffic` },
    ...(has('store') ? [{ id: 'store' as const, href: `/p/${slug}/traffic/store` }] : []),
    ...(has('play') ? [{ id: 'play' as const, href: `/p/${slug}/traffic/play` }] : []),
  ]
  if (tabs.length < 2) return null
  return (
    <nav aria-label={t('label')} className="flex gap-1 border-b border-border">
      {tabs.map((tab) => (
        <PeriodLink
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === current ? 'page' : undefined}
          className={cn(
            '-mb-px border-b-2 px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground',
            tab.id === current ? 'border-brand font-medium text-foreground' : 'border-transparent',
          )}
        >
          {t(tab.id)}
        </PeriodLink>
      ))}
    </nav>
  )
}
