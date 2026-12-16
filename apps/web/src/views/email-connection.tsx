import { listEmailSenders, listProjects } from '@octadash/db'
import { POSTMARK_USER } from '@octadash/integrations'
import { ArrowLeftIcon, ExternalLinkIcon, MailIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { CopyField } from '@/components/copy-field'
import {
  EmailProductSelect,
  EmailSecretDialog,
  EmailSelectorForm,
  RemoveEmailDialog,
} from '@/components/email-forms'
import { InfoTip } from '@/components/info-tip'
import { SettingsHeader } from '@/components/settings-page'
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
  type emailConnection,
  emailHookUrl,
  emailNeedsSecret,
  emailSecrets,
  providerOf,
} from '@/server/email'
import { canManage } from '@/server/session'

/**
 * One Resend, Postmark or Amazon SES connection: the webhook address and how
 * it proves itself, the steps at the provider, and each sender (domain, or
 * Postmark server and stream) with its product and its DKIM record.
 */
export async function EmailConnectionView({
  org,
  connection,
}: {
  org: { id: string; role: string }
  connection: NonNullable<Awaited<ReturnType<typeof emailConnection>>>
}) {
  const provider = providerOf(connection)
  const { db } = services()
  const [t, tc, format, locale, senders, products] = await Promise.all([
    getTranslations('emailSettings'),
    getTranslations('common'),
    getFormatter(),
    getLocale(),
    listEmailSenders(db, org.id, { connectionIds: [connection.id] }),
    listProjects(db, org.id),
  ])
  const lang = locale === 'pt-BR' ? 'pt-BR' : 'en'
  const manager = canManage(org.role)
  const now = new Date()
  const url = emailHookUrl(connection)
  const kept = emailSecrets(connection)
  const password = manager && provider?.secretBy === 'octadash' ? kept.secret : ''
  const needsSecret = emailNeedsSecret(connection)
  const slugOf = new Map(products.map((p) => [p.id, p.slug]))
  const nameOf = new Map(products.map((p) => [p.id, p.name]))
  const options = products.map((p) => ({ slug: p.slug, name: p.name }))
  const word = provider?.senderWord[lang] ?? ''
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
  const dkim = (s: (typeof senders)[number]) =>
    !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s.sender)
      ? t('dkim.notDomain')
      : !s.dkimSelector
        ? t('dkim.noSelector')
        : !s.dkimStatus
          ? t('dkim.waiting', { selector: s.dkimSelector })
          : t(`dkim.${s.dkimStatus}`, { selector: s.dkimSelector })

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
            {t('pageIntro', { provider: provider?.name ?? '', word })}
            <InfoTip label={t('infoLabel')} title={t('sectionTitle')}>
              {t('info')}
            </InfoTip>
          </span>
        }
        action={
          manager ? (
            <div className="flex flex-wrap gap-2">
              {provider?.secretBy === 'provider' && !needsSecret && (
                <EmailSecretDialog
                  connection={connection.id}
                  labels={secretLabels}
                  variant="outline"
                />
              )}
              <RemoveEmailDialog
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
          {t('setupTitle', { provider: provider?.name ?? '' })}
        </h2>
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
          {provider?.guide.steps.map((step) => (
            <li key={step.en}>{step[lang]}</li>
          ))}
        </ol>
        {provider && (
          <a
            href={provider.guide.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-fit items-center gap-1 text-sm text-brand underline-offset-4 hover:underline"
          >
            {t('guideLink', { provider: provider.name })}
            <ExternalLinkIcon aria-hidden className="size-3.5" />
          </a>
        )}
        <div className="flex max-w-2xl flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t('hookUrl')}</span>
            <CopyField value={url} label={t('hookUrl')} {...copy} />
          </div>
          {password && (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{t('basicUser')}</span>
                <CopyField value={POSTMARK_USER} label={t('basicUser')} {...copy} />
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="inline-flex items-center gap-1 text-sm font-medium">
                  {t('basicPassword')}
                  <InfoTip label={t('secret.infoLabel')} title={t('basicPassword')}>
                    {t('basicInfo')}
                  </InfoTip>
                </span>
                <CopyField value={password} label={t('basicPassword')} {...copy} />
              </div>
            </>
          )}
          {provider?.secretBy === 'certificate' && (
            <p className="text-sm text-muted-foreground">
              {kept.topic ? t('snsPinned', { topic: kept.topic }) : t('snsWaiting')}
            </p>
          )}
          {needsSecret && (
            <div className="flex flex-col items-start gap-2 rounded-xl border border-warn/40 bg-warn/5 p-4 text-sm">
              <span className="font-medium">{t('noSecret')}</span>
              <span className="text-muted-foreground">{t('secret.why')}</span>
              {manager && <EmailSecretDialog connection={connection.id} labels={secretLabels} />}
            </div>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {connection.webhook_at
            ? t('heard', { time: format.relativeTime(connection.webhook_at, now) })
            : t('waiting')}
        </p>
      </section>

      <section aria-labelledby="senders-title" className="flex flex-col gap-3">
        <h2 id="senders-title" className="inline-flex items-center gap-1 font-medium">
          {t('sendersTitle', { word })}
          <InfoTip label={t('dkimInfoLabel')} title={t('dkimTitle')}>
            {t('dkimInfo')}
          </InfoTip>
        </h2>
        {senders.length === 0 ? (
          <Empty className="border border-dashed border-border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MailIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h3>{t('sendersEmptyTitle', { word })}</h3>
              </EmptyTitle>
              <EmptyDescription>{t('sendersEmptyBody', { word })}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{t('productsHint', { word })}</p>
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('columns.sender')}</TableHead>
                    <TableHead>{t('columns.last')}</TableHead>
                    <TableHead>{t('columns.product')}</TableHead>
                    <TableHead>{t('columns.dkim')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {senders.map((s) => (
                    <TableRow key={s.sender}>
                      <TableCell className="font-medium break-all">{s.name}</TableCell>
                      <TableCell className="text-sm">
                        {format.relativeTime(s.seenAt, now)}
                      </TableCell>
                      <TableCell>
                        {manager ? (
                          <EmailProductSelect
                            connection={connection.id}
                            sender={s.sender}
                            current={s.projectId ? (slugOf.get(s.projectId) ?? '') : ''}
                            products={options}
                            label={t('productLabel', { name: s.name })}
                            none={t('noProduct')}
                            saved={tc('saved')}
                          />
                        ) : (
                          <span className="text-sm">
                            {(s.projectId && nameOf.get(s.projectId)) || t('noProduct')}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="flex flex-col gap-1.5 text-sm">
                        <span
                          className={
                            s.dkimStatus === 'missing' || s.dkimStatus === 'weak'
                              ? 'font-medium text-error'
                              : undefined
                          }
                        >
                          {dkim(s)}
                        </span>
                        {manager && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s.sender) && (
                          <EmailSelectorForm
                            connection={connection.id}
                            sender={s.sender}
                            current={s.dkimSelectorBy === 'person' ? (s.dkimSelector ?? '') : ''}
                            labels={{
                              field: t('selectorLabel', { name: s.name }),
                              placeholder: s.dkimSelector ?? t('selectorPlaceholder'),
                              save: t('selectorSave'),
                              saved: tc('saved'),
                            }}
                          />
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
    </div>
  )
}
