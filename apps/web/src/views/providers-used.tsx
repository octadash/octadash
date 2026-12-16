import { providersUsedBy } from '@octadash/db'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { duration } from '@/lib/duration'
import { services } from '@/server/context'

/**
 * Uptime of one product: the providers it uses whose status monitor lives in
 * another product (OpenAI watched once for every product that calls it). Its
 * own provider monitors are already in its board. Nothing shows without one.
 */
export async function ProvidersUsed({ orgId, projectId }: { orgId: string; projectId: string }) {
  const { db } = services()
  const [t, locale, providers] = await Promise.all([
    getTranslations('uptimeBoard.providers'),
    getLocale(),
    providersUsedBy(db, orgId, projectId),
  ])
  if (providers.length === 0) return null
  const now = Date.now()
  return (
    <section className="flex flex-col gap-3" aria-labelledby="providers-used-title">
      <h2
        id="providers-used-title"
        className="flex items-center gap-1 font-display text-lg font-semibold"
      >
        {t('title')}
        <InfoTip label={t('infoLabel')} title={t('title')}>
          {t('info')}
        </InfoTip>
      </h2>
      <ul className="flex flex-col divide-y rounded-xl border bg-card text-sm">
        {providers.map((provider) => {
          const down = provider.status === 'down' && !provider.paused
          return (
            <li
              key={provider.id}
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
            >
              <span className="flex items-center gap-1.5 font-medium">
                <span
                  aria-hidden
                  className={
                    down ? 'text-error' : provider.paused ? 'text-muted-foreground' : 'text-ok'
                  }
                >
                  {down ? '▲' : '●'}
                </span>
                {provider.name}
              </span>
              <span className="flex flex-wrap items-center gap-3">
                <span className={down ? 'font-medium text-error' : 'text-muted-foreground'}>
                  {provider.paused
                    ? t('paused')
                    : down
                      ? provider.status_since
                        ? t('downFor', {
                            time: duration(locale, now - provider.status_since.getTime()),
                          })
                        : t('down')
                      : provider.status === 'up'
                        ? t('up')
                        : t('waiting')}
                </span>
                <Link
                  href={`/p/${provider.project_slug}/uptime`}
                  className="text-brand underline underline-offset-2"
                >
                  {t('watchedIn', { product: provider.project_name })}
                </Link>
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
