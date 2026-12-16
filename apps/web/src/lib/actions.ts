/** An address that echoes the token back never puts it in an emergency's history. */
export function scrubSecret(text: string, secret: string | null): string {
  if (!secret) return text
  let out = text.split(secret).join('••••')
  const bare = secret.replace(/^(bearer|token|basic)\s+/i, '')
  if (bare.length >= 6) out = out.split(bare).join('••••')
  return out
}
