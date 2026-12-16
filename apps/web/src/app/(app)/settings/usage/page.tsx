import { getItemQuota, listOrgSources } from '@octadash/db'
import { usageMonth } from '@octadash/queue'
import { getFormatter, getTranslations } from 'next-intl/server'
import { setItemQuotaAction } from '@/actions/ingest-limits'
import { ActionForm } from '@/components/action-form'
import { Field } from '@/components/field'
import { InfoTip } from '@/components/info-tip'
import { IngestRulesDialog } from '@/components/ingest-rules-dialog'
import { RateLimitDialog } from '@/components/rate-limit-dialog'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import { SubmitButton } from '@/components/submit-button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'
import { readIngestUsage } from '@/server/live'
import { canManage, isOwner, requireWholeOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

/**
 * Settings › Usage and limits: what the ingest took this month for the
 * organization and what it refused (a source over its rate, the organization
 * over its quota), the monthly quota (owners) and each source's own rate.
 */
export default async function UsageLimitsPage() {
  const { org } = await requireWholeOrg()
  const { db } = services()
  const month = usageMonth(new Date())
  const [t, format, usage, quota, sources, products] = await Promise.all([
    getTranslations('ingestLimits'),
    getFormatter(),
    readIngestUsage(org.id, month),
    getItemQuota(db, org.id),
    listOrgSources(db, org.id),
    listProjects(db, org.id),
  ])
  const n = (value: number) => format.number(value)
  const owner = isOwner(org.role)
  const manager = canManage(org.role)
  const items = usage?.items ?? 0
  const percent = quota ? Math.min(100, Math.round((items / quota) * 100)) : null
  const productName = (id: string) => products.find((p) => p.id === id)?.name ?? ''
  const defaultRate = usage?.defaultRate ?? null
  const rateText = (own: number | null) =>
    own === null
      ? defaultRate === null
        ? t('rateDefault')
        : defaultRate === 0
          ? t('rateNone')
          : t('rateDefaultValue', { rate: n(defaultRate) })
      : own === 0
        ? t('rateNone')
        : t('rateValue', { rate: n(own) })

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <SettingsHeader title={t('title')} intro={t('intro')} />

      <SettingsCard title={t('monthTitle', { month })}>
        {usage === null ? (
          <p className="text-sm text-muted-foreground">{t('unavailable')}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm">
              {quota
                ? t('itemsOfQuota', { items: n(items), quota: n(quota), percent: percent ?? 0 })
                : t('items', { items: n(items) })}
            </p>
            {percent !== null && <Progress value={percent} aria-label={t('quotaLabel')} />}
            <p className="text-sm text-muted-foreground">
              {usage.refused.rate_limited + usage.refused.over_quota === 0
                ? t('noneRefused')
                : t('refused', {
                    rate: n(usage.refused.rate_limited),
                    quota: n(usage.refused.over_quota),
                  })}
            </p>
            {usage.leftOut.dropped + usage.leftOut.sampled > 0 && (
              <p className="text-sm text-muted-foreground">
                {t('leftOut', {
                  dropped: n(usage.leftOut.dropped),
                  sampled: n(usage.leftOut.sampled),
                })}
              </p>
            )}
          </div>
        )}
      </SettingsCard>

      <SettingsCard
        title={t('quotaTitle')}
        info={
          <InfoTip label={t('quotaInfoLabel')} title={t('quotaTitle')}>
            {t('quotaInfo')}
          </InfoTip>
        }
      >
        <ActionForm action={setItemQuotaAction} doneMessage={t('saved')}>
          <Field label={t('quotaField')} hint={owner ? t('quotaHint') : t('ownersOnly')}>
            <Input
              name="quota"
              inputMode="numeric"
              defaultValue={quota ?? ''}
              placeholder={t('quotaPlaceholder')}
              disabled={!owner}
            />
          </Field>
          {owner && <SubmitButton className="self-start">{t('save')}</SubmitButton>}
        </ActionForm>
      </SettingsCard>

      <SettingsCard
        title={t('sourcesTitle')}
        info={
          <InfoTip label={t('rateInfoLabel')} title={t('sourcesTitle')}>
            {t('rateInfo')} {t('rulesInfo')}
          </InfoTip>
        }
      >
        {sources.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noSources')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('source')}</TableHead>
                <TableHead className="text-right">{t('itemsColumn')}</TableHead>
                <TableHead className="text-right">{t('refusedColumn')}</TableHead>
                <TableHead className="text-right">{t('leftOutColumn')}</TableHead>
                <TableHead>{t('rateColumn')}</TableHead>
                {manager && (
                  <TableHead>
                    <span className="sr-only">{t('actions')}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sources.map((source) => {
                const counts = usage?.bySource[source.id]
                const refused = (counts?.rate_limited ?? 0) + (counts?.over_quota ?? 0)
                return (
                  <TableRow key={source.id}>
                    <TableCell>
                      <span className="font-medium">{source.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {productName(source.project_id)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {n(counts?.items ?? 0)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{n(refused)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {n((counts?.dropped ?? 0) + (counts?.sampled ?? 0))}
                    </TableCell>
                    <TableCell className="text-sm">{rateText(source.rate_limit)}</TableCell>
                    {manager && (
                      <TableCell className="flex justify-end gap-1">
                        <IngestRulesDialog
                          source={source.id}
                          name={source.name}
                          rules={source.ingest_rules}
                        />
                        <RateLimitDialog
                          source={source.id}
                          name={source.name}
                          current={source.rate_limit}
                          defaultRate={defaultRate}
                        />
                      </TableCell>
                    )}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </SettingsCard>
    </div>
  )
}
