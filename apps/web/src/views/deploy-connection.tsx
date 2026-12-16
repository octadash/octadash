import { listConnectionDeploys, listProjects } from '@octadash/db'
import { ArrowLeftIcon, ExternalLinkIcon, RocketIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { CopyField } from '@/components/copy-field'
import {
  DeployProductSelect,
  DeploySecretDialog,
  RemoveDeploysDialog,
} from '@/components/deploy-forms'
import { InfoTip } from '@/components/info-tip'
import { SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'
import {
  connectionTargets,
  type deployConnection,
  deployHookUrl,
  deploySecret,
  platformOf,
} from '@/server/deploys'
import { canManage } from '@/server/session'

/**
 * One GitHub or Vercel connection: the webhook address and secret, the steps
 * on the platform, each repository or project it named with its product, and
 * the last deploys it sent.
 */
export async function DeployConnectionView({
  org,
  connection,
}: {
  org: { id: string; role: string }
  connection: NonNullable<Awaited<ReturnType<typeof deployConnection>>>
}) {
  const platform = platformOf(connection)
  const { db } = services()
  const [t, tc, format, locale, targets, products, recent] = await Promise.all([
    getTranslations('deploys'),
    getTranslations('common'),
    getFormatter(),
    getLocale(),
    connectionTargets(connection.id),
    listProjects(db, org.id),
    listConnectionDeploys(db, connection.id, 10),
  ])
  const lang = locale === 'pt-BR' ? 'pt-BR' : 'en'
  const manager = canManage(org.role)
  const now = new Date()
  const url = deployHookUrl(connection)
  const secret = manager && platform?.secretBy === 'octadash' ? deploySecret(connection) : ''
  const needsSecret = platform?.secretBy === 'platform' && !connection.key_hint
  const slugOf = new Map(products.map((p) => [p.id, p.slug]))
  const nameOf = new Map(products.map((p) => [p.id, p.name]))
  const options = products.map((p) => ({ slug: p.slug, name: p.name }))
  const word = platform?.targetWord[lang] ?? ''
  const copy = { copyLabel: tc('copy'), copiedLabel: tc('copied') }
  const secretLabels = {
    button: needsSecret ? t('secret.paste') : t('secret.change'),
    title: t('secret.title'),
    body: t('secret.body'),
    secret: t('secret.label'),
    secretHint: t('secret.hint'),
    submit: t('secret.submit'),
    cancel: tc('cancel'),
  }

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <Link
        href="/settings/integrations"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        {t('back')}
      </Link>
      <SettingsHeader
        title={connection.name}
        intro={
          <span className="inline-flex flex-wrap items-center gap-1">
            {t('pageIntro', { platform: platform?.name ?? '', word })}
            <InfoTip label={t('infoLabel')} title={t('sectionTitle')}>
              {t('info')}
            </InfoTip>
          </span>
        }
        action={
          manager ? (
            <div className="flex flex-wrap gap-2">
              {platform?.secretBy === 'platform' && !needsSecret && (
                <DeploySecretDialog
                  connection={connection.id}
                  labels={secretLabels}
                  variant="outline"
                />
              )}
              <RemoveDeploysDialog
                connection={connection.id}
                labels={{
                  trigger: t('remove'),
                  title: t('removeTitle', { name: connection.name }),
                  body: t('removeBody'),
                  cancel: tc('cancel'),
                  confirm: t('removeConfirm'),
                }}
              />
            </div>
          ) : null
        }
      />

      <section aria-labelledby="setup-title" className="flex flex-col gap-3">
        <h2 id="setup-title" className="font-medium">
          {t('setupTitle', { platform: platform?.name ?? '' })}
        </h2>
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
          {platform?.guide.steps.map((step) => (
            <li key={step.en}>{step[lang]}</li>
          ))}
        </ol>
        {platform && (
          <a
            href={platform.guide.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-fit items-center gap-1 text-sm text-brand underline-offset-4 hover:underline"
          >
            {t('guideLink', { platform: platform.name })}
            <ExternalLinkIcon aria-hidden className="size-3.5" />
          </a>
        )}
        <div className="flex max-w-2xl flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t('hookUrl')}</span>
            <CopyField value={url} label={t('hookUrl')} {...copy} />
          </div>
          {secret && (
            <div className="flex flex-col gap-1.5">
              <span className="inline-flex items-center gap-1 text-sm font-medium">
                {t('secret.label')}
                <InfoTip label={t('secret.infoLabel')} title={t('secret.label')}>
                  {t('secret.githubInfo')}
                </InfoTip>
              </span>
              <CopyField value={secret} label={t('secret.label')} {...copy} />
            </div>
          )}
          {needsSecret && (
            <div className="flex flex-col items-start gap-2 rounded-xl border border-warn/40 bg-warn/5 p-4 text-sm">
              <span className="font-medium">{t('noSecret')}</span>
              <span className="text-muted-foreground">{t('secret.why')}</span>
              {manager && <DeploySecretDialog connection={connection.id} labels={secretLabels} />}
            </div>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {connection.webhook_at
            ? t('heard', { time: format.relativeTime(connection.webhook_at, now) })
            : t('waiting')}
        </p>
      </section>

      <section aria-labelledby="targets-title" className="flex flex-col gap-3">
        <h2 id="targets-title" className="font-medium">
          {t('targetsTitle', { word })}
        </h2>
        {targets.length === 0 ? (
          <Empty className="border border-dashed border-border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <RocketIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h3>{t('targetsEmptyTitle', { word })}</h3>
              </EmptyTitle>
              <EmptyDescription>{t('targetsEmptyBody', { word })}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{t('productsHint', { word })}</p>
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('columns.target')}</TableHead>
                    <TableHead className="text-right">{t('columns.deploys')}</TableHead>
                    <TableHead>{t('columns.last')}</TableHead>
                    <TableHead>{t('columns.product')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {targets.map((x) => (
                    <TableRow key={x.target}>
                      <TableCell className="font-medium">
                        {x.link ? (
                          <a
                            href={x.link}
                            target="_blank"
                            rel="noreferrer"
                            className="underline-offset-4 hover:underline"
                          >
                            {x.name}
                          </a>
                        ) : (
                          x.name
                        )}
                      </TableCell>
                      <TableCell className="text-right text-sm tabular-nums">{x.deploys}</TableCell>
                      <TableCell className="text-sm">
                        {x.lastAt ? format.relativeTime(x.lastAt, now) : '–'}
                      </TableCell>
                      <TableCell>
                        {manager ? (
                          <DeployProductSelect
                            connection={connection.id}
                            target={x.target}
                            current={x.projectId ? (slugOf.get(x.projectId) ?? '') : ''}
                            products={options}
                            label={t('productLabel', { name: x.name })}
                            none={t('noProduct')}
                            saved={tc('saved')}
                          />
                        ) : (
                          <span className="text-sm">
                            {(x.projectId && nameOf.get(x.projectId)) || t('noProduct')}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </section>

      {recent.length > 0 && (
        <section aria-labelledby="recent-title" className="flex flex-col gap-3">
          <h2 id="recent-title" className="font-medium">
            {t('recentTitle')}
          </h2>
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card text-sm">
            {recent.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                <span className="font-medium">{d.name}</span>
                <Badge variant="secondary">{d.environment || t('noEnvironment')}</Badge>
                <span className={d.status === 'failed' ? 'font-medium text-error' : undefined}>
                  {t(`statuses.${d.status}`)}
                </span>
                <span className="font-mono text-xs text-muted-foreground">
                  {d.version || d.commit.slice(0, 7)}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{d.message}</span>
                <span className="text-muted-foreground">
                  {format.relativeTime(d.startedAt, now)}
                </span>
                {d.url && (
                  <a
                    href={d.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-brand underline-offset-4 hover:underline"
                  >
                    {t('open')}
                    <ExternalLinkIcon aria-hidden className="size-3.5" />
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
