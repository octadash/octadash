/** Pulls a human message out of a Better Auth APIError (or any error). */
export function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'body' in error) {
    const body = (error as { body?: { message?: string } }).body
    if (body?.message) return body.message
  }
  return fallback
}

/** A step refused after too many failed tries (sign-in lock or Better Auth's rate limit). */
export function isTooManyAttempts(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { statusCode?: number; status?: string | number }
  return e.statusCode === 429 || e.status === 429 || e.status === 'TOO_MANY_REQUESTS'
}
