import { createHmac, timingSafeEqual } from 'node:crypto'

/** Constant-time check of a hex HMAC of the body. */
export function hmacMatches(
  algorithm: 'sha1' | 'sha256',
  secret: string,
  body: string,
  given: string,
): boolean {
  if (!secret || !given) return false
  const expected = createHmac(algorithm, secret).update(body, 'utf8').digest('hex')
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(given.trim().toLowerCase(), 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export type Obj = Record<string, unknown>

export const obj = (value: unknown): Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Obj) : {}

export const str = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''

/** A date from an ISO string or epoch milliseconds; `fallback` when neither. */
export function when(value: unknown, fallback: Date): Date {
  const date =
    typeof value === 'number' ? new Date(value) : typeof value === 'string' ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date : fallback
}

export class DeployHookBodyError extends Error {
  constructor(message = 'not a JSON object') {
    super(message)
  }
}

export function parseBody(body: string): Obj {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new DeployHookBodyError()
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new DeployHookBodyError()
  return parsed as Obj
}
