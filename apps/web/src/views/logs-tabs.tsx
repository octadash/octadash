import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { cn } from '@/lib/utils'

/** "Lines" and "Metrics" on top of a product's Logs: both come over OpenTelemetry with the same key. */
export async function LogsTabs({ slug, current }: { slug: string; current: 'lines' | 'metrics' }) {
  const t = await getTranslations('metricsArea.tabs')
  const tabs = [
    { id: 'lines', href: `/p/${slug}/logs` },
    { id: 'metrics', href: `/p/${slug}/logs/metrics` },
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
