import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { verifySignInCodeAction } from '@/actions/auth'
import { ActionForm } from '@/components/action-form'
import { Field } from '@/components/field'
import { SubmitButton } from '@/components/submit-button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getViewer } from '@/server/session'

/** Second step of sign-in, after the password: the code from the app or a backup code. */
export default async function SignInCodePage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const { next } = await searchParams
  if (await getViewer()) redirect('/all')
  const t = await getTranslations('auth')
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="font-display text-xl font-semibold">{t('codeTitle')}</h1>
        </CardTitle>
        <CardDescription>{t('codeIntro')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ActionForm action={verifySignInCodeAction}>
          {next && <input type="hidden" name="next" value={next} />}
          <Field label={t('code')} hint={t('codeHint')}>
            <Input
              name="code"
              autoComplete="one-time-code"
              autoCapitalize="off"
              spellCheck={false}
              maxLength={32}
              required
            />
          </Field>
          <div className="flex items-center gap-2">
            <Checkbox id="trust-device" name="trust" />
            <Label htmlFor="trust-device" className="font-normal">
              {t('trustDevice')}
            </Label>
          </div>
          <SubmitButton>{t('verify')}</SubmitButton>
        </ActionForm>
        <Link href="/sign-in" className="text-sm text-muted-foreground hover:text-brand">
          {t('backToSignIn')}
        </Link>
      </CardContent>
    </Card>
  )
}
