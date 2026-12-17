'use client'

import { KeyRound } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { passkeyAutofillSupported, passkeysSupported, signInWithPasskey } from '@/lib/passkeys'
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
 * use passkeys (an old browser, or an address without HTTPS). Where the
 * browser can, the passkeys also wait among the email field's suggestions
 * (its autocomplete ends in `webauthn`): picking one signs in at once.
 */
export function PasskeySignIn({ next, divider }: { next: string; divider?: boolean }) {
  const t = useTranslations('auth')
  const [supported, setSupported] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const autofill = useRef(false)
  const done = useRef(false)

  const fail = useCallback(
    (reason: string) => {
      if (reason !== 'cancelled')
        setError(reason === 'unknown' ? t('passkeyUnknown') : t('passkeyFailed'))
    },
    [t],
  )

  /** Offers the passkeys in the email field's suggestions until one is picked. */
  const armAutofill = useCallback(async () => {
    if (!autofill.current || done.current) return
    const result = await signInWithPasskey(true)
    if (result.ok) {
      done.current = true
      window.location.assign(next)
      return
    }
    // Cancelled: the button started its own step; it offers them again after.
    if (result.reason === 'cancelled') return
    // Only a passkey the person picked and this install no longer knows is
    // said and offered again. Anything else (the options refused, a rate
    // limit) happened without them: stop quietly rather than ask again and
    // again, and leave the button and the password to them.
    if (result.reason !== 'unknown') return
    fail(result.reason)
    void armAutofill()
  }, [next, fail])

  useEffect(() => {
    setSupported(passkeysSupported())
    void passkeyAutofillSupported().then((yes) => {
      autofill.current = yes
      void armAutofill()
    })
  }, [armAutofill])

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
            done.current = true
            window.location.assign(next)
            return
          }
          setPending(false)
          fail(result.reason)
          void armAutofill()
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
