import { createHash } from 'node:crypto'
import type { EmailEventType } from './types'

export { obj, str, when } from '../deploys/shared'

export class EmailHookBodyError extends Error {
  constructor(message = 'not the provider JSON') {
    super(message)
  }
}

export function parseJson(body: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new EmailHookBodyError()
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new EmailHookBodyError()
  return parsed as Record<string, unknown>
}

/** "Shop <no-reply@shop.example>" → "no-reply@shop.example". */
export function bareAddress(value: string): string {
  const match = /<([^<>\s]+@[^<>\s]+)>/.exec(value)
  return (match?.[1] ?? value).trim().toLowerCase()
}

/** The domain of an address, lower case; '' when it has none. */
export function domainOf(address: string): string {
  const at = bareAddress(address).lastIndexOf('@')
  return at > 0 ? bareAddress(address).slice(at + 1) : ''
}

const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const DOCUMENT =
  /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b|\b\d{3}-\d{2}-\d{4}\b/g

/**
 * Text with e-mail addresses and document numbers masked: subjects and
 * bounce messages often carry the recipient ("550 user@x.com unknown").
 */
export function maskPersonal(text: string, keep: string[] = []): string {
  const kept = new Set(keep.map((k) => k.toLowerCase()))
  return text
    .replace(EMAIL, (m) => (kept.has(m.toLowerCase()) ? m : '[email]'))
    .replace(DOCUMENT, '[document]')
}

/**
 * What Octadash keeps of a recipient: the domain (bounces at one mailbox
 * provider show up) and a hash keyed by the organization, to count people
 * without keeping their address.
 */
export function recipientOf(address: string, salt: string): { domain: string; hash: string } {
  const bare = bareAddress(address)
  if (!bare) return { domain: '', hash: '' }
  return {
    domain: domainOf(bare),
    hash: createHash('sha256').update(`${salt}:${bare}`).digest('hex').slice(0, 32),
  }
}

/** A stable key for an event that has no id of its own. */
export function eventKey(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)
}

/** Text cut to a size a table cell holds. */
export function short(text: string, max = 500): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/**
 * Tags of the e-mails that let people in (welcome, confirmation, password,
 * login codes, invites), as a case-insensitive pattern ClickHouse (RE2) and
 * JavaScript both read.
 */
export const ACCESS_TAG_PATTERN =
  'welcome|boas|confirm|verif|password|senha|reset|magic|login|code|codigo|código|otp|invite|convite'

/** True for a tag of an e-mail that lets people in. */
export function isAccessEmail(tag: string): boolean {
  return tag !== '' && new RegExp(ACCESS_TAG_PATTERN, 'i').test(tag)
}

/** Events that count as a problem with sending. */
export const PROBLEM_TYPES: readonly EmailEventType[] = ['bounced', 'complained', 'failed']
