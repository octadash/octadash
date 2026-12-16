import { createPublicKey } from 'node:crypto'
import type { DkimStatus, EmailTotals } from '@octadash/db'
import type { TxtResolver } from './security-checks'

/**
 * E-mail checks: the bounce and complaint signal (`email_problems`) and the
 * DKIM record of each sending domain (`email_dkim`).
 */

/** Bounce and complaint percents of a window, over sends (or deliveries plus bounces). */
export function emailRates(totals: Pick<EmailTotals, 'base' | 'hardBounced' | 'complained'>) {
  const base = totals.base
  return {
    base,
    bouncePercent: base > 0 ? (totals.hardBounced / base) * 100 : 0,
    complaintPercent: base > 0 ? (totals.complained / base) * 100 : 0,
  }
}

/**
 * Whether a product's e-mail is in trouble: hard bounces at `bounce` percent
 * or `complaints` spam complaints per 1,000 e-mails, with at least `emails`
 * sent. Once
 * open, it stays until both fall to three quarters of their mark, so a rate
 * at the edge does not open and close all day.
 */
export function emailInTrouble(
  totals: Pick<EmailTotals, 'base' | 'hardBounced' | 'complained'>,
  params: Record<string, number>,
  open: boolean,
): boolean {
  const { base, bouncePercent, complaintPercent } = emailRates(totals)
  if (base < (params.emails ?? 25)) return false
  const factor = open ? 0.75 : 1
  return (
    bouncePercent >= (params.bounce ?? 4) * factor ||
    complaintPercent >= ((params.complaints ?? 1) / 10) * factor
  )
}

/** A domain a DKIM record can be looked up under: has a dot, no slash (not a Postmark server). */
export function isMailDomain(sender: string): boolean {
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(sender)
}

/** DNS answers that mean "there is no such record", not "the lookup failed". */
const MISSING = new Set(['ENOTFOUND', 'ENODATA', 'NOTFOUND', 'NODATA'])

/**
 * The DKIM record at `<selector>._domainkey.<domain>` (CNAMEs, as Amazon SES
 * uses, are followed by the resolver). Null when the lookup itself failed,
 * so a resolver hiccup never reads as a missing key.
 */
export async function checkDkim(
  resolver: TxtResolver,
  domain: string,
  selector: string,
): Promise<{ status: DkimStatus; detail: string } | null> {
  const name = `${selector}._domainkey.${domain}`
  let records: string[]
  try {
    records = (await resolver.resolveTxt(name)).map((chunks) => chunks.join(''))
  } catch (err) {
    if (MISSING.has((err as { code?: string }).code ?? ''))
      return { status: 'missing', detail: name }
    return null
  }
  const record = records.find((r) => /(^|;)\s*p=/.test(r))
  if (!record) return { status: 'missing', detail: name }
  const tags = new Map(
    record
      .split(';')
      .map((part) => part.trim().split('='))
      .filter((pair) => pair.length >= 2)
      .map(([k, ...v]) => [(k ?? '').trim().toLowerCase(), v.join('=').replace(/\s+/g, '')]),
  )
  const key = tags.get('p') ?? ''
  // An empty p= means the key was revoked.
  if (!key) return { status: 'missing', detail: `${name}: revoked (p= is empty)` }
  if ((tags.get('k') ?? 'rsa').toLowerCase() === 'ed25519')
    return { status: 'ok', detail: `${name}: ed25519` }
  try {
    const bits =
      createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' })
        .asymmetricKeyDetails?.modulusLength ?? 0
    if (bits > 0 && bits < 1024) return { status: 'weak', detail: `${name}: ${bits} bits` }
    return { status: 'ok', detail: bits ? `${name}: ${bits} bits` : name }
  } catch {
    return { status: 'ok', detail: name }
  }
}

/** What the e-mail and onboarding signal reads of a product: last 24 hours and the week before. */
export interface AccessWindow {
  /** Sign-ups in the last 24 hours. */
  signups: number
  /** E-mails that let people in (welcome, confirmation, password, invite): sent, delivered, hard bounces. */
  base: number
  delivered: number
  hardBounced: number
  /** Those delivered in the 7 days before: shows they usually arrive. */
  weekDelivered: number
}

/**
 * Whether the e-mails that let people in may be blocking them: people keep
 * signing up (at least `signedUp` in 24 hours) and those e-mails either stopped
 * being delivered (none in 24 hours, while at least one a day arrived the week
 * before) or hard-bounce at `accessBounce` percent (with 5 or more sent).
 * Open, it holds until bounces fall to three quarters of the mark and some
 * arrive again.
 */
export function accessBlocked(
  w: AccessWindow,
  params: Record<string, number>,
  open: boolean,
): 'missing' | 'bouncing' | null {
  if (w.signups < (params.signedUp ?? 5)) return null
  if (w.delivered === 0 && w.weekDelivered >= 7) return 'missing'
  const factor = open ? 0.75 : 1
  if (w.base >= 5 && (w.hardBounced / w.base) * 100 >= (params.accessBounce ?? 10) * factor)
    return 'bouncing'
  return null
}
