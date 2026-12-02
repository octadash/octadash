/** A six-digit code comes from the authenticator app; anything else is read as a backup code. */
export function isAppCode(code: string): boolean {
  return /^\d{6}$/.test(code)
}

/**
 * The secret inside an authenticator link (`otpauth://totp/...?secret=...`),
 * shown under the QR code for apps that take it typed in.
 */
export function totpSecret(uri: string): string | undefined {
  try {
    const secret = new URL(uri).searchParams.get('secret')
    return secret ? secret.replace(/(.{4})/g, '$1 ').trim() : undefined
  } catch {
    return undefined
  }
}
