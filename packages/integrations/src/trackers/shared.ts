import type { IntegrationContext } from '../types'
import { TrackerError } from './types'

/** Calls a tracker's API and returns its JSON, or throws TrackerError with what it said. */
export async function call(
  ctx: IntegrationContext,
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: unknown },
): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await ctx.fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        accept: 'application/json',
        'user-agent': 'Octadash',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: ctx.signal,
    })
  } catch {
    throw new TrackerError('Could not reach it. Check the address and try again.')
  }
  const text = await response.text()
  let json: Record<string, unknown> = {}
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    // Not JSON: the status says enough.
  }
  if (!response.ok) {
    if (response.status === 401) throw new TrackerError('The token was refused.')
    if (response.status === 403)
      throw new TrackerError('The token cannot do this: give it write access to issues.')
    if (response.status === 404) throw new TrackerError('Not found, or the token cannot see it.')
    throw new TrackerError(`It answered ${response.status}: ${messageOf(json, text)}`)
  }
  return json
}

function messageOf(json: Record<string, unknown>, text: string) {
  if (typeof json.message === 'string') return json.message.slice(0, 300)
  const errors = json.errorMessages ?? json.errors
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0] as unknown
    if (typeof first === 'string') return first.slice(0, 300)
    if (first && typeof first === 'object' && 'message' in first)
      return String((first as { message: unknown }).message).slice(0, 300)
  }
  if (errors && typeof errors === 'object') return JSON.stringify(errors).slice(0, 300)
  return text.slice(0, 300)
}
