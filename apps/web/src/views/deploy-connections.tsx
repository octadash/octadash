import { listConnections } from '@octadash/db'
import { DEPLOY_PLATFORMS, deployPlatform } from '@octadash/integrations'
import { RocketIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { DeployConnectDialog } from '@/components/deploy-forms'
import { InfoTip } from '@/components/info-tip'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'
import { connectionTargets } from '@/server/deploys'

/**
 * Settings › Integrations, "Code and deploys": each GitHub or Vercel webhook,
 * when it last spoke and how many repositories or projects have a product.
 */
export async function DeployConnections({ orgId, manager }: { orgId: string; manager: boolean }) {
  const { db } = services()
  const [t, tc, format, locale, connections] = await Promise.all([
    getTranslations('deploys'),
    getTranslations('common'),
    getFormatter(),
    getLocale(),
    listConnections(db, orgId),
  ])
  const lang = locale === 'pt-BR' ? 'pt-BR' : 'en'
  const now = new Date()
  const mine = connections.filter((c) => deployPlatform(c.integration))
  const rows = await Promise.all(
    mine.map(async (c) => {
      const platform = deployPlatform(c.integration)
      const targets = await connectionTargets(c.id)
      return {
        id: c.id,
        name: c.name,
        platform: platform?.name ?? c.integration,
        noSecret: platform?.secretBy === 'platform' && !c.key_hint,
        failing: c.status === 'failing',
        state: c.webhook_at
          ? t('heard', { time: format.relativeTime(c.webhook_at, now) })
          : t('waiting'),
        targets: t('targetsCount', {
          count: targets.length,
          owned: targets.filter((x) => x.projectId).length,
        }),
      }
    }),
  )
  const docs = `https://docs.octadash.com${lang === 'pt-BR' ? '/pt' : ''}/use/deploys`

  return (
    <section className="flex flex-col gap-3" aria-labelledby="deploys-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 id="deploys-title" className="font-display text-lg font-semibold">
            {t('sectionTitle')}
          </h2>
          <p className="inline-flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
            {t('sectionIntro')}
            <InfoTip label={t('infoLabel')} title={t('sectionTitle')}>
              {t('info')}{' '}
              <a href={docs} target="_blank" rel="noreferrer" className="text-brand underline">
                {t('docs')}
              </a>
            </InfoTip>
          </p>
        </div>
        {manager && (
          <DeployConnectDialog
            platforms={DEPLOY_PLATFORMS.map((p) => ({
              id: p.id,
              name: p.name,
              hint: t(`platformHints.${p.id}`),
            }))}
            labels={{
              button: t('connect.button'),
              title: t('connect.title'),
              body: t('connect.body'),
              platform: t('connect.platform'),
              name: t('connect.name'),
              nameHint: t('connect.nameHint'),
              submit: t('connect.submit'),
              cancel: tc('cancel'),
            }}
            variant={rows.length > 0 ? 'outline' : 'default'}
          />
        )}
      </div>
      {rows.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
          <RocketIcon aria-hidden className="size-4 shrink-0" />
          {t('sectionEmpty')}
        </p>
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.connection')}</TableHead>
                <TableHead>{t('columns.state')}</TableHead>
                <TableHead>{t('columns.targets')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Link
                      href={`/settings/integrations/${r.id}`}
                      className="font-medium text-brand underline-offset-4 hover:underline"
                    >
                      {r.name}
                    </Link>
                    <Badge variant="secondary" className="ml-2">
                      {r.platform}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">
                    {r.noSecret ? (
                      <span className="font-medium text-warn">{t('noSecret')}</span>
                    ) : (
                      <span className={r.failing ? 'font-medium text-error' : undefined}>
                        {r.failing ? t('failing') : r.state}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">{r.targets}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
