import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * "I'm on it" from an alert e-mail: a link signed with the install's secret
 * that names the organization, the person the e-mail went to and the
 * emergencies it was about. Nothing is stored; the panel checks the signature
 * and the date. Opening it only shows a button, so a mail scanner that opens
 * every link takes nothing.
 */
export interface TakeClaim {
  org: string
  user: string
  incidents: string[]
  /** Until when it works, in milliseconds. */
  until: number
}

/** A day: long enough to answer a page, short enough not to linger in a mailbox. */
export const TAKE_LINK_TTL_MS = 24 * 60 * 60_000

/** One link names at most this many emergencies; a page about more lists the first. */
export const TAKE_LINK_MAX = 20

function mac(secret: string, payload: string) {
  return createHmac('sha256', secret).update(`take-link:${payload}`).digest('base64url')
}

export function signTakeLink(secret: string, claim: TakeClaim): string {
  const compact = {
    o: claim.org,
    u: claim.user,
    i: claim.incidents.slice(0, TAKE_LINK_MAX),
    x: claim.until,
  }
  const payload = Buffer.from(JSON.stringify(compact)).toString('base64url')
  return `${payload}.${mac(secret, payload)}`
}

/** The claim of a link, or null when it was changed or is too old. */
export function readTakeLink(secret: string, token: string, now: Date): TakeClaim | null {
  const [payload, signature, extra] = token.split('.')
  if (!payload || !signature || extra !== undefined) return null
  const expected = Buffer.from(mac(secret, payload))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  try {
    const raw = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      o?: unknown
      u?: unknown
      i?: unknown
      x?: unknown
    }
    if (
      typeof raw.o !== 'string' ||
      typeof raw.u !== 'string' ||
      !Array.isArray(raw.i) ||
      typeof raw.x !== 'number' ||
      raw.x < now.getTime()
    ) {
      return null
    }
    return { org: raw.o, user: raw.u, incidents: raw.i.map(String), until: raw.x }
  } catch {
    return null
  }
}

/** The panel address of a take link. */
export function takeLinkUrl(panelUrl: string, secret: string, claim: TakeClaim): string {
  return `${panelUrl.replace(/\/+$/, '')}/take?t=${signTakeLink(secret, claim)}`
}
