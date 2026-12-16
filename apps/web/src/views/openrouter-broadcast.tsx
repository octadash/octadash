import { listSources } from '@octadash/db'
import { openrouterBroadcast } from '@octadash/snippets'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { OpenRouterBroadcastFields } from '@/components/openrouter-broadcast'
import { services } from '@/server/context'
import { getProjectBySlug } from '@/server/visible'

/**
 * AI cost with no code, for apps that call models through OpenRouter: what to
 * paste in OpenRouter's Observability so it sends a trace of each request
 * (model, tokens, what it billed) to this product. One destination per
 * product, with its API key filter on that product's keys.
 */
export async function OpenRouterBroadcast({
  orgId,
  slug,
  heading: Heading = 'h3',
}: {
  orgId: string
  slug: string
  heading?: 'h2' | 'h3'
}) {
  const { db, env } = services()
  const project = await getProjectBySlug(db, orgId, slug)
  if (!project) return null
  const [sources, t, tc, locale] = await Promise.all([
    listSources(db, orgId, project.id),
    getTranslations('openrouterBroadcast'),
    getTranslations('common'),
    getLocale(),
  ])
  const ingestUrl = env.OCTADASH_INGEST_URL
  const withKey = sources.flatMap((s) =>
    s.public_key
      ? [{ id: s.id, name: s.name, ...openrouterBroadcast({ ingestUrl, publicKey: s.public_key }) }]
      : [],
  )
  const docs = `https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/send-data/ai#openrouter-with-no-code`
  return (
    <section aria-labelledby="openrouter-broadcast" className="flex flex-col gap-3">
      <Heading id="openrouter-broadcast" className="font-medium">
        {t('title')}
      </Heading>
      <p className="text-sm text-muted-foreground">{t('body')}</p>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li>
          {t.rich('steps.open', {
            link: (chunks) => (
              <a
                href="https://openrouter.ai/settings/observability"
                target="_blank"
                rel="noreferrer"
                className="text-brand underline underline-offset-4"
              >
                {chunks}
              </a>
            ),
          })}
        </li>
        <li>{t('steps.destination')}</li>
        <li>{t('steps.privacy')}</li>
        <li>{t('steps.filter')}</li>
        <li>{t('steps.test')}</li>
      </ol>
      {withKey.length > 0 ? (
        <OpenRouterBroadcastFields
          sources={withKey}
          labels={{
            source: t('source'),
            endpoint: t('endpoint'),
            headers: t('headers'),
            copy: tc('copy'),
            copied: tc('copied'),
          }}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {t.rich('noSource', {
            link: (chunks) => (
              <Link
                href={`/p/${project.slug}/settings/sources`}
                className="text-brand underline underline-offset-4"
              >
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
      <p className="text-sm text-muted-foreground">{t('once')}</p>
      <p className="text-sm">
        <a
          href={docs}
          target="_blank"
          rel="noreferrer"
          className="text-brand underline underline-offset-4"
        >
          {t('docs')}
        </a>
      </p>
    </section>
  )
}
