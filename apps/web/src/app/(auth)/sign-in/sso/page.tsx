import { ssoOffered } from '@octadash/auth'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { ssoSignInAction } from '@/actions/sso'
import { ActionForm } from '@/components/action-form'
import { Field } from '@/components/field'
import { SubmitButton } from '@/components/submit-button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { services } from '@/server/context'
import { getViewer } from '@/server/session'

/** What the provider's way back can say went wrong, in the person's words. */
const KNOWN = [
  'sso_email_outside_domain',
  'sso_account_unconfirmed',
  'sso_not_in_group',
  'signup_disabled',
] as const

/**
 * Sign in with SSO: the work email decides the organization's identity
 * provider, which then asks for the password (and its own second step).
 */
export default async function SsoSignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>
}) {
  const { next, error } = await searchParams
  if (await getViewer()) redirect('/all')
  if (!(await ssoOffered(services().pool))) redirect('/sign-in')
  const t = await getTranslations('sso.signIn')
  const code = KNOWN.find((k) => k === error?.replace(/ /g, '_'))
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="font-display text-xl font-semibold">{t('title')}</h1>
        </CardTitle>
        <CardDescription>{t('intro')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {code ? t(`errors.${code}`) : t('errors.generic')}
          </p>
        )}
        <ActionForm action={ssoSignInAction}>
          {next && <input type="hidden" name="next" value={next} />}
          <Field label={t('email')} hint={t('emailHint')}>
            <Input name="email" type="email" autoComplete="email" required />
          </Field>
          <SubmitButton>{t('continue')}</SubmitButton>
        </ActionForm>
        <Link
          href={next ? `/sign-in?next=${encodeURIComponent(next)}` : '/sign-in'}
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          {t('back')}
        </Link>
      </CardContent>
    </Card>
  )
}
