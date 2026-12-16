import { getTranslations } from 'next-intl/server'
import { signOutAction } from '@/actions/auth'
import { SignInSecurity } from '@/components/sign-in-security'
import { Button } from '@/components/ui/button'

/**
 * The whole panel while the organization requires two-step sign-in and this
 * person has not turned it on: why, and the two ways to do it. Nothing else
 * opens until one of them is done.
 */
export async function TwoStepGate({ userId, orgName }: { userId: string; orgName: string }) {
  const t = await getTranslations('twoStepGate')
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('intro', { org: orgName })}</p>
      </div>
      <SignInSecurity userId={userId} twoFactorOn={false} />
      <form action={signOutAction}>
        <Button type="submit" variant="outline">
          {t('signOut')}
        </Button>
      </form>
    </main>
  )
}
