import { needsSetup } from '@octadash/auth'
import { LinkIcon, ShieldAlertIcon } from 'lucide-react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { linkChatAction } from '@/actions/chat-links'
import { ActionForm } from '@/components/action-form'
import { FormNotice } from '@/components/form-notice'
import { SubmitButton } from '@/components/submit-button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CHAT_NAMES, readLink } from '@/server/chat-actions'
import { services } from '@/server/context'
import { getViewer, listMemberships } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('chatLink')
  return { title: t('pageTitle') }
}

/**
 * Where a chat sends someone who pressed "I'm on it" or "Resolved" before
 * their chat account was linked. Signed out, they sign in and come back; then
 * they see which chat person becomes them, and confirm. The press that
 * brought them here is done right after.
 */
export default async function ChatLinkPage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string }>
}) {
  const { t: token = '' } = await searchParams
  const t = await getTranslations('chatLink')
  const { env, pool } = services()
  const claim = readLink(env.OCTADASH_SECRET, token, new Date())

  const problem = (text: string) => (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="flex items-center gap-2 font-display text-xl font-semibold">
            <ShieldAlertIcon className="size-5 text-destructive" aria-hidden />
            {t('problemTitle')}
          </h1>
        </CardTitle>
        <CardDescription>{text}</CardDescription>
      </CardHeader>
    </Card>
  )
  if (!claim) return problem(t('expired'))

  const viewer = await getViewer()
  if (!viewer) {
    if (await needsSetup(pool)) redirect('/setup')
    redirect(`/sign-in?next=${encodeURIComponent(`/chat-link?t=${token}`)}`)
  }
  const org = (await listMemberships(viewer.user.id)).find((o) => o.id === claim.org)
  if (!org) return problem(t('notMember'))
  const chat = CHAT_NAMES[claim.integration] ?? claim.integration

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="flex items-center gap-2 font-display text-xl font-semibold">
            <LinkIcon className="size-5 text-brand" aria-hidden />
            {t('title', { chat })}
          </h1>
        </CardTitle>
        <CardDescription className="flex flex-col gap-2">
          <span>{t('intro', { chat, name: claim.name, org: org.name })}</span>
          <span>{t('signedInAs', { email: viewer.user.email })}</span>
          {claim.action && (
            <span>{claim.action === 'take' ? t('thenTake') : t('thenResolve')}</span>
          )}
          <span className="text-warn">{t('onlyIfYou', { chat })}</span>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm action={linkChatAction} className="flex flex-col gap-3">
          <input type="hidden" name="token" value={token} />
          <SubmitButton className="self-start">{t('confirm')}</SubmitButton>
          <FormNotice />
        </ActionForm>
      </CardContent>
    </Card>
  )
}
