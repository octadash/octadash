import { type NextRequest, NextResponse } from 'next/server'
import { contentSecurityPolicy, newNonce } from './lib/csp'

/** An IPv4 or IPv6 address, which is never a status page's own domain. */
const IP = /^(\d{1,3}(\.\d{1,3}){3}|\[?[0-9a-f:]+\]?)$/i

/**
 * Every page gets a fresh nonce and the Content Security Policy that names it
 * (see `lib/csp.ts`). Next.js reads the policy from the request headers and
 * puts the nonce on the scripts it writes; the response carries the same
 * policy to the browser.
 *
 * Status pages on the owner's own domain (`status.example.com` pointed at the
 * panel): the root of a host that is not the panel's is answered by the page
 * of that domain. Only `/` is rewritten, so the panel, its API and its files
 * never pass through there.
 */
export function proxy(request: NextRequest) {
  const nonce = newNonce()
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === 'development')
  const headers = new Headers(request.headers)
  headers.set('x-nonce', nonce)
  headers.set('Content-Security-Policy', policy)

  const domain = request.nextUrl.pathname === '/' ? statusDomain(request) : null
  let response: NextResponse
  if (domain) {
    const url = request.nextUrl.clone()
    url.pathname = `/status-domain/${encodeURIComponent(domain)}`
    response = NextResponse.rewrite(url, { request: { headers } })
  } else {
    response = NextResponse.next({ request: { headers } })
  }
  response.headers.set('Content-Security-Policy', policy)
  return response
}

/** The host when it is a status page's own domain, else null. */
function statusDomain(request: NextRequest): string | null {
  const host = (request.headers.get('host') ?? '').toLowerCase().replace(/:\d+$/, '')
  const panel = process.env.OCTADASH_URL
  if (!host || !panel || host === 'localhost' || IP.test(host)) return null
  try {
    return host === new URL(panel).hostname.toLowerCase() ? null : host
  } catch {
    return null
  }
}

export const config = {
  matcher: [
    {
      // Pages only: not the API, the hooks, Next.js files or anything with an
      // extension (icons, images), and not link prefetches, which carry no HTML.
      source: '/((?!api/|hooks/|_next/|[^?]*\\.[a-z0-9]+$).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
}
