import { type NextRequest, NextResponse } from 'next/server'

/** An IPv4 or IPv6 address, which is never a status page's own domain. */
const IP = /^(\d{1,3}(\.\d{1,3}){3}|\[?[0-9a-f:]+\]?)$/i

/**
 * Status pages on the owner's own domain (`status.example.com` pointed at the
 * panel): the root of a host that is not the panel's is answered by the page
 * of that domain. Only `/` is matched, so the panel, its API and its files
 * never pass through here.
 */
export function proxy(request: NextRequest) {
  const host = (request.headers.get('host') ?? '').toLowerCase().replace(/:\d+$/, '')
  const panel = process.env.OCTADASH_URL
  if (!host || !panel || host === 'localhost' || IP.test(host)) return NextResponse.next()
  let panelHost: string
  try {
    panelHost = new URL(panel).hostname.toLowerCase()
  } catch {
    return NextResponse.next()
  }
  if (host === panelHost) return NextResponse.next()
  const url = request.nextUrl.clone()
  url.pathname = `/status-domain/${encodeURIComponent(host)}`
  return NextResponse.rewrite(url)
}

export const config = { matcher: '/' }
