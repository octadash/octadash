/**
 * The panel's Content Security Policy. Scripts run only from the panel itself
 * and only when they carry the page's nonce: Next.js puts it on every script
 * it writes (its runtime, the page's chunks and the inline data it streams),
 * and `'strict-dynamic'` lets those load the chunks they import. A script an
 * attacker manages to put in a page has no nonce and does not run.
 *
 * Styles are not restricted: the panel and its charts set inline styles, which
 * a nonce cannot cover, and a style cannot run code.
 *
 * Every panel page already renders per request (they read the session), so a
 * nonce per response costs nothing: no page was cached before.
 */
export function contentSecurityPolicy(nonce: string, dev = false): string {
  return [
    // React rebuilds server error stacks with eval in development only.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/** A fresh nonce: 128 random bits in base64, never reused. */
export function newNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes))
}
