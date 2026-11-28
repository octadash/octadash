import { setProjectBrowserAddress } from '@octadash/db'
import {
  type BrowserAddressCheck,
  checkBrowserAddress,
  normalizeBrowserAddress,
} from '@octadash/uptime'
import { services } from './context'

export type BrowserAddressResult =
  | { ok: true; address: string | null }
  | Extract<BrowserAddressCheck, { ok: false }>

/**
 * Sets a product's own address for the browser script after loading the
 * script through it, or clears it with null. Nothing is saved when the check
 * fails, so the snippets never point at an address that does not reach the
 * ingest.
 */
export async function saveBrowserAddress(
  orgId: string,
  projectId: string,
  value: string | null,
): Promise<BrowserAddressResult> {
  const { db, env } = services()
  if (value === null || value.trim() === '') {
    await setProjectBrowserAddress(db, orgId, projectId, null)
    return { ok: true, address: null }
  }
  const allowPrivate = env.OCTADASH_UPTIME_ALLOW_PRIVATE
  const address = normalizeBrowserAddress(value, allowPrivate)
  if (!address) return { ok: false, reason: 'invalid' }
  const check = await checkBrowserAddress(address, { allowPrivate })
  if (!check.ok) return check
  await setProjectBrowserAddress(db, orgId, projectId, address)
  return { ok: true, address }
}

/** What each failure means, for a person or an AI app. */
export const BROWSER_ADDRESS_ERRORS: Record<
  Extract<BrowserAddressCheck, { ok: false }>['reason'],
  string
> = {
  invalid: 'Give a full https address, such as https://e.example.com or https://example.com/m.',
  blocked: 'That address resolves to a private network.',
  unreachable: 'Nothing answered at that address. Check the DNS record and the certificate.',
  redirect: 'The address redirects. Point it straight at the ingest, without a redirect.',
  status: 'The address answered with an error instead of the Octadash script.',
  not_octadash:
    'The address answered, but not with the Octadash script: it does not reach the ingest yet.',
}
