import { listSources } from '@octadash/db'
import { COST_TABS } from '@octadash/snippets/costs'
import { getLocale, getTranslations } from 'next-intl/server'
import { CostInstall } from '@/components/cost-install'
import { services } from '@/server/context'
import { getProjectBySlug } from '@/server/visible'

/**
 * Usage cost from the app's own code: a `$cost` event for each use it pays a
 * provider for (a map load, a phone minute, a search request), named with the
 * customer, for cost and margin per customer.
 */
export async function AppCosts({ orgId, slug }: { orgId: string; slug: string }) {
  const { db, env } = services()
  const project = await getProjectBySlug(db, orgId, slug)
  if (!project) return null
  const [sources, t, tc, locale] = await Promise.all([
    listSources(db, orgId, project.id),
    getTranslations('appCosts'),
    getTranslations('common'),
    getLocale(),
  ])
  const withKey = sources.flatMap((s) =>
    s.public_key ? [{ id: s.id, name: s.name, publicKey: s.public_key }] : [],
  )
  const docs = `https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/send-data/costs`
  return (
    <section aria-labelledby="app-costs" className="flex flex-col gap-3">
      <h2 id="app-costs" className="font-medium">
        {t('title')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('body')}</p>
      {withKey.length > 0 ? (
        <CostInstall
          ingestUrl={env.OCTADASH_INGEST_URL}
          sources={withKey}
          labels={{
            code: t('code'),
            source: t('source'),
            copy: tc('copy'),
            copied: tc('copied'),
            tabs: Object.fromEntries(COST_TABS.map((p) => [p, t(`tabs.${p}`)])) as Record<
              (typeof COST_TABS)[number],
              string
            >,
          }}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{t('noSource')}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {t.rich('more', {
          link: (chunks) => (
            <a
              href={docs}
              target="_blank"
              rel="noreferrer"
              className="text-brand underline underline-offset-4"
            >
              {chunks}
            </a>
          ),
        })}
      </p>
    </section>
  )
}
