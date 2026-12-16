import { listConnections, listEmailSenders } from '@octadash/db'
import { EMAIL_PROVIDERS, emailProvider } from '@octadash/integrations'
import { MailIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { EmailConnectDialog } from '@/components/email-forms'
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
import { emailNeedsSecret } from '@/server/email'

/**
 * Settings › Integrations, "E-mail": each Resend, Postmark or Amazon SES
 * webhook, when it last spoke and how many of its senders have a product.
 */
export async function EmailConnections({ orgId, manager }: { orgId: string; manager: boolean }) {
  const { db } = services()
  const [t, tc, format, locale, connections, senders] = await Promise.all([
    getTranslations('emailSettings'),
    getTranslations('common'),
    getFormatter(),
    getLocale(),
    listConnections(db, orgId),
    listEmailSenders(db, orgId),
  ])
  const lang = locale === 'pt-BR' ? 'pt-BR' : 'en'
  const now = new Date()
  const rows = connections
    .filter((c) => emailProvider(c.integration))
    .map((c) => {
      const mine = senders.filter((s) => s.connectionId === c.id)
      return {
        id: c.id,
        name: c.name,
        provider: emailProvider(c.integration)?.name ?? c.integration,
        noSecret: emailNeedsSecret(c),
        failing: c.status === 'failing',
        state: c.webhook_at
          ? t('heard', { time: format.relativeTime(c.webhook_at, now) })
          : t('waiting'),
        senders: t('sendersCount', {
          count: mine.length,
          owned: mine.filter((s) => s.projectId).length,
        }),
      }
    })
  const docs = `https://docs.octadash.com${lang === 'pt-BR' ? '/pt' : ''}/use/email`

  return (
    <section className="flex flex-col gap-3" aria-labelledby="email-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 id="email-title" className="font-display text-lg font-semibold">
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
          <EmailConnectDialog
            providers={EMAIL_PROVIDERS.map((p) => ({
              id: p.id,
              name: p.name,
              hint: t(`providerHints.${p.id}`),
            }))}
            labels={{
              button: t('connect.button'),
              title: t('connect.title'),
              body: t('connect.body'),
              provider: t('connect.provider'),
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
          <MailIcon aria-hidden className="size-4 shrink-0" />
          {t('sectionEmpty')}
        </p>
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.connection')}</TableHead>
                <TableHead>{t('columns.state')}</TableHead>
                <TableHead>{t('columns.senders')}</TableHead>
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
                      {r.provider}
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
                  <TableCell className="text-sm">{r.senders}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
