import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { usdMicros } from '@/lib/ai-money'
import type { ExplanationView } from '@/server/ai-explain'
import { ExplainButton } from './explain-button'
import { InfoTip } from './info-tip'
import { Badge } from './ui/badge'
import { Spinner } from './ui/spinner'

const FAILURES = [
  'key',
  'model',
  'limit',
  'refused',
  'timeout',
  'provider',
  'answer',
  'lost',
] as const

/**
 * "Explain with AI" on an emergency: the button, the latest answer and the
 * earlier ones. Hypotheses say "may be" and carry their evidence; nothing here
 * acts on anything.
 */
export async function EmergencyExplain({
  incidentId,
  enabled,
  manager,
  explanations,
  timeZone,
}: {
  incidentId: string
  /** A key is saved and turned on. */
  enabled: boolean
  /** Can turn it on (owner or admin). */
  manager: boolean
  explanations: ExplanationView[]
  timeZone: string
}) {
  const [t, locale] = await Promise.all([getTranslations('ai.explain'), getLocale()])
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone })
  const [latest, ...earlier] = explanations
  const running = latest?.status === 'running'

  const one = (e: ExplanationView) => {
    if (e.status === 'running') {
      return (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden />
          {t('running')}
        </p>
      )
    }
    const footer = (
      <p className="text-xs text-muted-foreground">
        {t('footer', {
          model: e.model,
          time: when.format(e.createdAt),
          cost: usdMicros(e.costMicros, locale),
        })}
      </p>
    )
    if (e.status === 'failed' || !e.answer) {
      const reason = FAILURES.includes(e.error as (typeof FAILURES)[number])
        ? (e.error as (typeof FAILURES)[number])
        : 'provider'
      return (
        <div className="flex flex-col gap-1">
          <p className="text-sm text-error">{t(`failed.${reason}`)}</p>
          {footer}
        </div>
      )
    }
    const answer = e.answer
    return (
      <div className="flex flex-col gap-3">
        {answer.summary && <p className="text-sm">{answer.summary}</p>}
        {answer.hypotheses.length > 0 ? (
          <ol className="flex flex-col gap-3">
            {answer.hypotheses.map((h, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the answer never changes once saved
              <li key={i} className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{h.title}</span>
                  <Badge variant="outline">{t(`likelihood.${h.likelihood}`)}</Badge>
                </div>
                {h.evidence.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      {t('evidence')}
                    </span>
                    <ul className="flex list-disc flex-col gap-0.5 ps-5 text-sm">
                      {h.evidence.map((fact, j) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: the answer never changes once saved
                        <li key={j}>{fact}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {h.check && (
                  <p className="text-sm">
                    <span className="font-medium">{t('check')}</span> {h.check}
                  </p>
                )}
                {h.fix && (
                  <p className="text-sm">
                    <span className="font-medium">{t('fix')}</span> {h.fix}
                  </p>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">{t('noHypotheses')}</p>
        )}
        {answer.missing.length > 0 && (
          <p className="text-sm text-muted-foreground">
            {t('missing', { list: answer.missing.join('; ') })}
          </p>
        )}
        {footer}
      </div>
    )
  }

  return (
    <section
      aria-labelledby="explain-title"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-1">
        <h2 id="explain-title" className="font-semibold">
          {t('title')}
        </h2>
        <InfoTip label={t('infoLabel')} title={t('title')}>
          {t('info')}
        </InfoTip>
      </div>
      {!enabled ? (
        <p className="text-sm text-muted-foreground">
          {manager ? (
            <>
              {t('offManager')}{' '}
              <Link href="/settings/ai" className="text-brand underline underline-offset-2">
                {t('turnOn')}
              </Link>
            </>
          ) : (
            t('off')
          )}
        </p>
      ) : (
        <>
          {!latest && <p className="text-sm text-muted-foreground">{t('intro')}</p>}
          {!running && (
            <ExplainButton incidentId={incidentId} label={latest ? t('again') : t('explain')} />
          )}
        </>
      )}
      <div aria-live="polite" className="flex flex-col gap-3">
        {latest && one(latest)}
      </div>
      {earlier.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            {t('earlier', { count: earlier.length })}
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            {earlier.map((e) => (
              <div key={e.id}>{one(e)}</div>
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
