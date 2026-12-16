import { needsSetup, ssoOffered } from '@octadash/auth'
import { Building2Icon } from 'lucide-react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { signInAction } from '@/actions/auth'
import { ActionForm } from '@/components/action-form'
import { Field } from '@/components/field'
import { PasskeySignIn } from '@/components/passkey-sign-in'
import { SocialSignIn } from '@/components/social-sign-in'
import { SubmitButton } from '@/components/submit-button'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { services } from '@/server/context'
import { safeNext } from '@/server/safe-next'
import { getViewer } from '@/server/session'
import { offeredProviders } from '@/server/social'

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>
}) {
  const { next, error } = await searchParams
  if (await needsSetup(services().pool)) redirect('/setup')
  if (await getViewer()) redirect('/all')
  const t = await getTranslations('auth')
  const providers = offeredProviders()
  const sso = await ssoOffered(services().pool)
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="font-display text-xl font-semibold">{t('signInTitle')}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error === 'social' && (
          <p role="alert" className="text-sm text-destructive">
            {t('socialFailed')}
          </p>
        )}
        <ActionForm action={signInAction}>
          {next && <input type="hidden" name="next" value={next} />}
          {/* "webauthn": the browser offers this install's passkeys among the suggestions. */}
          <Field label={t('email')}>
            <Input name="email" type="email" autoComplete="username webauthn" required />
          </Field>
          <Field label={t('password')}>
            <Input name="password" type="password" autoComplete="current-password" required />
          </Field>
          <SubmitButton>{t('signIn')}</SubmitButton>
        </ActionForm>
        {providers.length > 0 ? (
          <SocialSignIn providers={providers} next={next}>
            <PasskeySignIn next={safeNext(next)} />
          </SocialSignIn>
        ) : (
          <PasskeySignIn next={safeNext(next)} divider />
        )}
        {sso && (
          <Button asChild variant="outline" className="w-full">
            <Link href={next ? `/sign-in/sso?next=${encodeURIComponent(next)}` : '/sign-in/sso'}>
              <Building2Icon data-icon="inline-start" aria-hidden />
              {t('continueWithSso')}
            </Link>
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
