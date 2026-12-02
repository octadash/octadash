'use client'

import { KeyRound } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { passkeysSupported, signInWithPasskey } from '@/lib/passkeys'
import { Button } from './ui/button'

export function OrDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      {label}
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

/**
 * "Sign in with a passkey" on the sign-in page. Hidden where the browser can't
 * use passkeys (an old browser, or an address without HTTPS).
 */
export function PasskeySignIn({ next, divider }: { next: string; divider?: boolean }) {
  const t = useTranslations('auth')
  const [supported, setSupported] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => setSupported(passkeysSupported()), [])
  if (!supported) return null
  return (
    <div className="flex flex-col gap-3">
      {divider && <OrDivider label={t('or')} />}
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={pending}
        onClick={async () => {
          setPending(true)
          setError(undefined)
          const result = await signInWithPasskey()
          if (result.ok) {
            // A full load, so the server reads the new session cookie.
            window.location.assign(next)
            return
          }
          setPending(false)
          if (result.reason !== 'cancelled')
            setError(result.reason === 'unknown' ? t('passkeyUnknown') : t('passkeyFailed'))
        }}
      >
        <KeyRound aria-hidden="true" />
        {t('passkeySignIn')}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
