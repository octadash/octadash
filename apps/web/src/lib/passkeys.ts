/**
 * The browser half of passkeys: the device makes or uses the key, Better Auth's
 * routes under /api/auth check it. The panel never sees the key itself.
 */
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from '@simplewebauthn/browser'

/** Why a passkey step failed, for the message the person sees. */
export type PasskeyFailure =
  /** The person closed the device's prompt or it timed out. */
  | 'cancelled'
  /** This device already holds a passkey for this account. */
  | 'exists'
  /** Adding a passkey needs a recent sign-in. */
  | 'stale'
  /** The passkey is not one this install knows (deleted, or from another address). */
  | 'unknown'
  | 'failed'

export type PasskeyResult = { ok: true } | { ok: false; reason: PasskeyFailure }

export function passkeysSupported(): boolean {
  return typeof window !== 'undefined' && browserSupportsWebAuthn()
}

/** The browser can offer passkeys among the email field's suggestions (conditional UI). */
export async function passkeyAutofillSupported(): Promise<boolean> {
  return passkeysSupported() && (await browserSupportsWebAuthnAutofill().catch(() => false))
}

function failure(error: unknown): PasskeyFailure {
  if (error instanceof WebAuthnError) {
    if (error.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') return 'exists'
    if (error.code === 'ERROR_CEREMONY_ABORTED') return 'cancelled'
  }
  const name =
    error instanceof WebAuthnError
      ? (error.cause as { name?: string } | undefined)?.name
      : (error as { name?: string } | undefined)?.name
  if (name === 'InvalidStateError') return 'exists'
  if (name === 'NotAllowedError' || name === 'AbortError') return 'cancelled'
  return 'failed'
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Makes a passkey on this device for the signed-in person. */
export async function addPasskey(name: string): Promise<PasskeyResult> {
  const options = await fetch(
    `/api/auth/passkey/generate-register-options?name=${encodeURIComponent(name)}`,
  )
  if (options.status === 401 || options.status === 403) return { ok: false, reason: 'stale' }
  if (!options.ok) return { ok: false, reason: 'failed' }
  let response: unknown
  try {
    response = await startRegistration({ optionsJSON: await options.json() })
  } catch (error) {
    return { ok: false, reason: failure(error) }
  }
  const verified = await post('/api/auth/passkey/verify-registration', { response, name })
  if (verified.status === 401 || verified.status === 403) return { ok: false, reason: 'stale' }
  return verified.ok ? { ok: true } : { ok: false, reason: 'failed' }
}

/**
 * Signs in with a passkey the device offers; the session cookie comes back
 * with the answer. With `autofill`, the passkeys wait among the suggestions of
 * the field marked `webauthn` and the promise ends only when the person picks
 * one (or another passkey step starts, which ends it as cancelled).
 */
export async function signInWithPasskey(autofill = false): Promise<PasskeyResult> {
  const options = await fetch('/api/auth/passkey/generate-authenticate-options')
  if (!options.ok) return { ok: false, reason: 'failed' }
  let response: unknown
  try {
    response = await startAuthentication({
      optionsJSON: await options.json(),
      useBrowserAutofill: autofill,
    })
  } catch (error) {
    return { ok: false, reason: failure(error) }
  }
  const verified = await post('/api/auth/passkey/verify-authentication', { response })
  if (verified.ok) return { ok: true }
  // 401: the device offered a passkey this install no longer has (removed here).
  return { ok: false, reason: verified.status === 401 ? 'unknown' : 'failed' }
}
