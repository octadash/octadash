import { assertPublicUrl, BlockedAddressError, readLimited } from './net'

/**
 * A product's own address for the browser script: a subdomain of the product
 * pointed at the ingest (`https://e.pagebird.com`), or a path its app proxies
 * to the ingest (`https://pagebird.com/m`). Optional: without it the script
 * loads from the ingest's address. With it, the script and its data travel on
 * the product's own domain, which ad blockers do not block by name.
 */

/** The address as stored: https, no query or fragment, no trailing slash. Null when it is not one. */
export function normalizeBrowserAddress(value: string, allowHttp = false): string | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) return null
  if (url.username || url.password || url.search || url.hash) return null
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
}

export type BrowserAddressCheck =
  | { ok: true }
  | {
      ok: false
      reason: 'invalid' | 'blocked' | 'unreachable' | 'redirect' | 'status' | 'not_octadash'
      status?: number
    }

/** Any neutral prefix works for the check; the ingest serves the script at all of them. */
const CHECK_PATH = '/octchk/l.js'

/**
 * Loads the script through the address, as a browser would, and checks the
 * Octadash script came back: the subdomain or the proxy reaches the ingest.
 */
export async function checkBrowserAddress(
  address: string,
  options: { allowPrivate: boolean; timeoutMs?: number; fetch?: typeof fetch },
): Promise<BrowserAddressCheck> {
  const base = normalizeBrowserAddress(address, options.allowPrivate)
  if (!base) return { ok: false, reason: 'invalid' }
  const url = new URL(`${base}${CHECK_PATH}`)
  try {
    await assertPublicUrl(url, options.allowPrivate)
  } catch (err) {
    if (err instanceof BlockedAddressError) return { ok: false, reason: 'blocked' }
    return { ok: false, reason: 'unreachable' }
  }
  let response: Response
  try {
    response = await (options.fetch ?? fetch)(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
      headers: { 'user-agent': 'Octadash address check' },
    })
  } catch {
    return { ok: false, reason: 'unreachable' }
  }
  if (response.status >= 300 && response.status < 400) {
    return { ok: false, reason: 'redirect', status: response.status }
  }
  if (!response.ok) return { ok: false, reason: 'status', status: response.status }
  const body = await readLimited(response, 16_384)
  if (!body.includes('window.octadash'))
    return { ok: false, reason: 'not_octadash', status: response.status }
  return { ok: true }
}
