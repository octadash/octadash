import type { SocialProvider } from '@octadash/auth'
import { getTranslations } from 'next-intl/server'
import { socialSignInAction } from '@/actions/auth'
import { Button } from './ui/button'

const NAMES: Record<SocialProvider, string> = { google: 'Google', github: 'GitHub' }

/**
 * "Continue with Google" and "Continue with GitHub", only for the providers
 * this install has keys for; nothing at all when it has none.
 */
export async function SocialSignIn({
  providers,
  next,
}: {
  providers: SocialProvider[]
  next?: string
}) {
  if (providers.length === 0) return null
  const t = await getTranslations('auth')
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        {t('or')}
        <span className="h-px flex-1 bg-border" />
      </div>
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
