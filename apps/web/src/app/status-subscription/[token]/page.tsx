import { statusSubscription } from '@octadash/db'
import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { confirmSubscriptionAction, leaveSubscriptionAction } from '@/actions/status-subscribe'
import { Button } from '@/components/ui/button'
import { services } from '@/server/context'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { robots: { index: false, follow: false } }

/**
 * An address's own page for one status page subscription, reached from the
 * e-mails: confirm it, or leave. Buttons, not links, so a mail scanner that
 * opens every link changes nothing.
 */
export default async function StatusSubscriptionPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>
  searchParams: Promise<{ done?: string; page?: string; locale?: string }>
}) {
  const { token } = await params
  const query = await searchParams
  const found = await statusSubscription(services().db, token)
  const locale = (found?.locale ?? query.locale) === 'pt-BR' ? 'pt-BR' : 'en'
  const t = await getTranslations({ locale, namespace: 'statusPage.subscription' })
  const pageHref = found ? `/status/${found.slug}` : query.page ? `/status/${query.page}` : null

  let title: string
  let body: string
  if (!found) {
    title = query.done === 'left' ? t('leftTitle') : t('missingTitle')
    body = query.done === 'left' ? t('left') : t('missing')
  } else if (!found.confirmed_at) {
    title = t('pendingTitle')
    body = t('pending', { email: found.email, title: found.title })
  } else {
    title = query.done === 'confirmed' ? t('confirmedTitle') : t('activeTitle')
    body = t('active', { email: found.email, title: found.title })
  }

  return (
    <div lang={locale} className="min-h-dvh bg-background text-foreground">
      <main className="mx-auto flex max-w-lg flex-col gap-6 px-4 py-14">
        <h1 className="font-display text-2xl font-semibold">{title}</h1>
        <p role="status" className="text-muted-foreground">
          {body}
        </p>
        {found && (
          <div className="flex flex-wrap gap-2">
            {!found.confirmed_at && (
              <form action={confirmSubscriptionAction}>
                <input type="hidden" name="token" value={token} />
                <Button type="submit">{t('confirm')}</Button>
              </form>
            )}
            <form action={leaveSubscriptionAction}>
              <input type="hidden" name="token" value={token} />
              <Button type="submit" variant="outline">
                {t('leave')}
              </Button>
            </form>
          </div>
        )}
        {pageHref && (
          <a href={pageHref} className="text-sm underline underline-offset-4">
            {t('back')}
          </a>
        )}
      </main>
    </div>
  )
}
