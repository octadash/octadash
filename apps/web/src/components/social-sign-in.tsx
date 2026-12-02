import type { SocialProvider } from '@octadash/auth'
import { getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { socialSignInAction } from '@/actions/auth'
import { OrDivider } from './passkey-sign-in'
import { Button } from './ui/button'

const NAMES: Record<SocialProvider, string> = { google: 'Google', github: 'GitHub' }

/**
 * "Continue with Google" and "Continue with GitHub", only for the providers
 * this install has keys for; nothing at all when it has none. `children` (the
 * passkey button) goes first, under the same "or".
 */
export async function SocialSignIn({
  providers,
  next,
  children,
}: {
  providers: SocialProvider[]
  next?: string
  children?: ReactNode
}) {
  if (providers.length === 0) return null
  const t = await getTranslations('auth')
  return (
    <div className="flex flex-col gap-3">
      <OrDivider label={t('or')} />
      {children}
      {providers.map((provider) => (
        <form key={provider} action={socialSignInAction}>
          <input type="hidden" name="provider" value={provider} />
          {next && <input type="hidden" name="next" value={next} />}
          <Button type="submit" variant="outline" className="w-full">
            {t('continueWith', { provider: NAMES[provider] })}
          </Button>
        </form>
      ))}
    </div>
  )
}
