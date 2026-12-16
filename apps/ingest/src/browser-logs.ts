import { BROWSER_LOG_SCOPE, BROWSER_SERVICE, type QueuedLog } from '@octadash/db'
import { z } from 'zod'
import { parseUserAgent } from './context'
import type { IngestScope } from './keys'
import { toLogRows } from './logs'
import type { OtlpLog } from './otlp'

/** Lines taken from one request; the script sends at most 20 at a time and 100 per page load. */
export const MAX_BROWSER_LOGS_PER_REQUEST = 100

const SEVERITY: Record<string, number> = { debug: 5, info: 9, log: 9, warn: 13, error: 17 }

/**
 * A console line of the browser script (`console.error`, `console.warn`), sent
 * beside events in the Octadash format: `{ key, session_id, logs: [...] }`.
 */
export const browserLogSchema = z.object({
  /** Milliseconds since 1970 or ISO 8601. Missing means "now". */
  timestamp: z.union([z.number().int().nonnegative(), z.iso.datetime({ offset: true })]).optional(),
  level: z.string().max(20).optional(),
  message: z.string().max(8_000),
  attributes: z
    .record(z.string().max(200), z.union([z.string().max(4_000), z.number(), z.boolean()]))
    .optional(),
})

export type BrowserLog = z.infer<typeof browserLogSchema>

/** Who sent the lines, read from the request as for page views. */
export interface BrowserSender {
  userAgent: string
  country: string
  /** The day's visitor hash, the same page views and errors carry. */
  visitor: string
}

/**
 * Console lines as rows for the `logs` stream: the service `browser`, the
 * session id and page the script sent, and the browser, system and device
 * read from the request. They go through the same masking as any log line, so
 * an e-mail or a card number in a message never reaches the table.
 */
export function toBrowserLogRows(
  scope: IngestScope,
  logs: BrowserLog[],
  sessionId: string,
  sender: BrowserSender,
  received: Date,
): QueuedLog[] {
  const agent = parseUserAgent(sender.userAgent)
  const context: Record<string, string> = {}
  if (sessionId) context['session.id'] = sessionId.slice(0, 200)
  if (agent.browser) context['browser.name'] = agent.browser
  if (agent.os) context['os.name'] = agent.os
  if (agent.device) context['device.type'] = agent.device
  if (sender.country) context['geo.country.iso_code'] = sender.country
  if (sender.visitor) context['octadash.visitor'] = sender.visitor
  const otlp = logs.slice(0, MAX_BROWSER_LOGS_PER_REQUEST).map((log): OtlpLog => {
    const at = log.timestamp === undefined ? Number.NaN : new Date(log.timestamp).getTime()
    const level = (log.level ?? 'error').toLowerCase()
    const attributes: Record<string, string> = {}
    for (const [k, v] of Object.entries(log.attributes ?? {})) attributes[k] = String(v)
    return {
      timeUnixNano: Number.isFinite(at) ? BigInt(at) * 1_000_000n : 0n,
      observedTimeUnixNano: 0n,
      severityNumber: SEVERITY[level] ?? 0,
      severityText: level,
      body: log.message,
      traceId: '',
      spanId: '',
      scope: BROWSER_LOG_SCOPE,
      attributes: { ...attributes, ...context },
      resource: { 'service.name': BROWSER_SERVICE, 'telemetry.sdk.name': 'octadash.browser' },
    }
  })
  return toLogRows(scope, otlp, received)
}
