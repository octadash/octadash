import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { DataExportForm, EXPORT_KIND_NAMES } from '@/components/data-export-form'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

const day = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Settings › Data export: every member downloads the raw rows Octadash keeps
 * (events, errors, logs, uptime checks, AI calls, payments...) as CSV or
 * NDJSON. The same download, and every tool of the MCP server, are in the
 * REST API for scripts and other tools.
 */
export default async function DataExportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const [{ org }, t, query] = await Promise.all([
    requireOrg(),
    getTranslations('dataExport'),
    searchParams,
  ])
  const products = await listProjects(services().db, org.id)
  const now = new Date()
  const isDay = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined)
  const kind = (EXPORT_KIND_NAMES as readonly string[]).includes(query.kind ?? '')
    ? (query.kind as (typeof EXPORT_KIND_NAMES)[number])
    : 'events'
  const product = products.some((p) => p.slug === query.product) ? (query.product ?? '') : ''

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader title={t('title')} intro={t('intro')} />
      <SettingsCard title={t('downloadTitle')}>
        <DataExportForm
          products={products.map((p) => ({ slug: p.slug, name: p.name }))}
          initial={{
            kind,
            product,
            from: isDay(query.from) ?? day(new Date(now.getTime() - 6 * 86_400_000)),
            to: isDay(query.to) ?? day(now),
            format: query.format === 'ndjson' ? 'ndjson' : 'csv',
          }}
        />
      </SettingsCard>
      <SettingsCard title={t('apiTitle')}>
        <p className="text-sm text-muted-foreground">
          {t.rich('apiText', {
            tokens: (chunks) => (
              <Link
                href="/settings/api-tokens"
                className="text-brand underline-offset-4 hover:underline"
              >
                {chunks}
              </Link>
            ),
          })}
        </p>
        <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs">
          <code>{`curl -H "Authorization: Bearer oct_..." \\
  "${services().env.OCTADASH_URL.replace(/\/+$/, '')}/api/v1/export/events?from=${day(new Date(now.getTime() - 6 * 86_400_000))}&to=${day(now)}"`}</code>
        </pre>
        <p className="text-sm text-muted-foreground">
          {t.rich('apiDocs', {
            docs: (chunks) => (
              <a
                href="https://docs.octadash.com/use/api"
                className="text-brand underline-offset-4 hover:underline"
              >
                {chunks}
              </a>
            ),
          })}
        </p>
      </SettingsCard>
    </div>
  )
}
