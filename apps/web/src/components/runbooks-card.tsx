import { INCIDENT_KINDS, listRules, NOTICE_KINDS } from '@octadash/db'
import { getTranslations } from 'next-intl/server'
import { services } from '@/server/context'
import { RunbookDialog } from './runbook-dialog'
import { Card } from './ui/card'

/**
 * Settings › Alert rules: one runbook per kind of emergency, shown on each
 * emergency of that kind and in its first message. A monitor's own runbook
 * wins over the one here.
 */
export async function RunbooksCard({ orgId, canEdit }: { orgId: string; canEdit: boolean }) {
  const [rules, t, ta] = await Promise.all([
    listRules(services().db, orgId, null),
    getTranslations('alerts.runbooks'),
    getTranslations('alerts'),
  ])
  const kinds = INCIDENT_KINDS.filter((kind) => !NOTICE_KINDS.includes(kind))
  return (
    <section aria-labelledby="runbooks-title" className="flex flex-col gap-3">
      <div className="flex max-w-2xl flex-col gap-1">
        <h2 id="runbooks-title" className="font-display text-xl font-semibold">
          {t('title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('intro')}</p>
      </div>
      <Card className="gap-0 divide-y divide-border overflow-hidden py-0">
        {kinds.map((kind) => {
          const runbook = rules.find((r) => r.kind === kind)?.runbook ?? null
          const title = ta(`kinds.${kind}.title`)
          return (
            <div key={kind} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 max-w-xl flex-col gap-0.5">
                <p className="font-medium">{title}</p>
                <p className="truncate text-sm text-muted-foreground">
                  {runbook ? runbook.split('\n')[0] : t('none')}
                </p>
              </div>
              {canEdit && <RunbookDialog kind={kind} title={title} current={runbook} />}
            </div>
          )
        })}
      </Card>
    </section>
  )
}
