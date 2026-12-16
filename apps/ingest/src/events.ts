import { uuidv7 } from '@octadash/core'
import { type EventRow, NO_SOURCE, toClickHouseTime } from '@octadash/db'
import { z } from 'zod'
import { browserLogSchema, MAX_BROWSER_LOGS_PER_REQUEST } from './browser-logs'
import { withClient } from './client'
import { type PageFields, pageFields, parseUserAgent } from './context'
import { withAccount } from './customer'
import type { IngestScope } from './keys'
import { personId, withoutPersonalData } from './privacy'
import { redact } from './redact'
import { BROWSER_ID, persistentVisitor } from './visitor'

export const MAX_EVENTS_PER_REQUEST = 1_000
export const MAX_PROPERTIES_BYTES = 32 * 1024
/** Clocks drift; an event dated further ahead than this gets the time it arrived. */
const MAX_FUTURE_MS = 60 * 60 * 1000

const eventSchema = z.object({
  event: z.string().trim().min(1).max(200),
  /** ISO 8601 or milliseconds since 1970. Missing means "now". */
  timestamp: z.union([z.iso.datetime({ offset: true }), z.number().int().nonnegative()]).optional(),
  distinct_id: z.string().max(200).optional(),
  session_id: z.string().max(200).optional(),
  uuid: z.uuid().optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
})

/**
 * Octadash's own event format (`POST /o/v1/events`). The browser script and the
 * Node SDK send this. The key may come in the body because navigator.sendBeacon
 * cannot set headers.
 */
export const batchSchema = z
  .object({
    key: z.string().optional(),
    events: z.array(eventSchema).max(MAX_EVENTS_PER_REQUEST).default([]),
    /** The browser script's console lines (see browser-logs.ts), with the tab's session. */
    session_id: z.string().max(200).optional(),
    logs: z.array(browserLogSchema).max(MAX_BROWSER_LOGS_PER_REQUEST).optional(),
  })
  .refine((batch) => batch.events.length > 0 || (batch.logs?.length ?? 0) > 0, {
    message: 'Send at least one event or log line.',
    path: ['events'],
  })

export type IncomingEvent = z.infer<typeof eventSchema>

/** When an event happened: its own time, unless missing or too far ahead. */
export function eventTime(value: IncomingEvent['timestamp'], received: Date): Date {
  if (value === undefined) return received
  const date = new Date(value)
  if (Number.isNaN(date.getTime()) || date.getTime() - received.getTime() > MAX_FUTURE_MS) {
    return received
  }
  return date
}

export class PropertiesTooLargeError extends Error {
  override name = 'PropertiesTooLargeError'
}

/** What the request says about who sent it; see context.ts. */
export interface Sender {
  /** Set when the request came from a browser (it carried an Origin or Referer). */
  ip: string
  userAgent: string
  country: string
  /**
   * The request's user agent even when no browser sent it: an app's own
   * client (CFNetwork on iOS, okhttp on Android) tells the system and device.
   */
  clientAgent?: string
  /** The request carried an Origin or a Referer. */
  fromBrowser?: boolean
  /** The request's Origin header: a browser extension's says so. */
  origin?: string
  /** Hash for an address and browser on the received day. */
  visitor(ip: string, userAgent: string): Promise<string>
}

const PAGE_EVENTS = new Set(['$pageview', '$pageleave', '$screen', '$web_vitals'])

/**
 * A screen of an app (`$screen`, sent by @octadash/react-native and PostHog's
 * mobile SDKs) has no address: its name is the page and the app's bundle id
 * the host, so Traffic lists screens as it lists pages.
 */
function screenFields(event: IncomingEvent): Partial<PageFields> {
  if (event.event !== '$screen' || event.properties?.$current_url) return {}
  const name = text(event.properties?.$screen_name, 1000).trim()
  return {
    ...(name ? { path: name } : {}),
    host: text(event.properties?.$app_namespace, 255).toLowerCase(),
  }
}

/** PostHog's `$device_type` (Mobile, Tablet, Desktop) as a device. */
function deviceOf(value: unknown): 'desktop' | 'mobile' | 'tablet' | '' {
  const v = typeof value === 'string' ? value.toLowerCase() : ''
  return v === 'mobile' || v === 'tablet' || v === 'desktop' ? v : ''
}

function text(value: unknown, max = 1000): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/**
 * The visitor of an event. A browser is its address and user agent, hashed
 * with the day's salt, or the id it keeps when the source counts returning
 * visitors. An app has no address that speaks for the person (the request
 * comes from the phone's HTTP client), so its install id (`$visitor_id`) takes
 * that place: hashed with the day's salt too, or kept across days.
 */
async function visitorOf(
  scope: IngestScope,
  sender: Sender,
  sentId: unknown,
  ip: string,
  userAgent: string,
): Promise<string> {
  const id = typeof sentId === 'string' && BROWSER_ID.test(sentId) ? sentId : ''
  if (id && scope.visitor_mode === 'persistent') return persistentVisitor(scope.project_id, id)
  if (id && !ip && !userAgent) return sender.visitor('', `app:${id}`)
  return sender.visitor(ip, userAgent)
}

/**
 * Turns validated events into the rows the worker writes to ClickHouse. A
 * server SDK sends on behalf of a visitor, so `$ip` and `$user_agent` in the
 * properties (PostHog's names) win over the request's own. `$visitor_id`, the
 * id the browser keeps, counts only when the source counts returning visitors,
 * and is never stored as it came. Nor is the person: `distinct_id` is kept as
 * a hash, and properties that look personal are dropped (see privacy.ts).
 */
/** Longest answer to a survey kept, in characters. */
export const MAX_SURVEY_ANSWER = 2000

/**
 * A survey answer is free text someone typed: e-mails, documents, cards and
 * keys in it are masked as in a log line, and it is cut at MAX_SURVEY_ANSWER.
 * PostHog's surveys send one `$survey_response` key per question.
 */
export function maskedAnswers(properties: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(properties)) {
    out[k] =
      k.startsWith('$survey_response') && typeof v === 'string'
        ? redact(v.slice(0, MAX_SURVEY_ANSWER)).text
        : v
  }
  return out
}

export async function toEventRows(
  scope: IngestScope,
  events: IncomingEvent[],
  sender: Sender,
  received: Date = new Date(),
): Promise<EventRow[]> {
  const receivedAt = toClickHouseTime(received)
  const rows: EventRow[] = []
  for (const event of events) {
    const { $visitor_id: browserId, ...given } = event.properties ?? {}
    const sent = event.event === 'survey sent' ? maskedAnswers(given) : given
    const ip = text(event.properties?.$ip, 100) || sender.ip
    const userAgent = text(event.properties?.$user_agent) || sender.userAgent
    const client = parseUserAgent(userAgent)
    // An app calling from a phone has no browser, but its HTTP client and
    // the SDK's own properties ($os, $device_type) still say where it runs.
    const app = userAgent ? null : parseUserAgent(sender.clientAgent ?? '')
    const appOs = app && /cfnetwork|okhttp/i.test(sender.clientAgent ?? '') ? app.os : ''
    const os = client.os || text(event.properties?.$os, 50) || appOs
    const device =
      client.device ||
      deviceOf(event.properties?.$device_type) ||
      (appOs ? (app?.device ?? '') : '')
    const kept = withClient(withoutPersonalData(withAccount(sent)).properties, {
      lib: text(event.properties?.$lib, 100),
      os,
      origin: sender.origin ?? '',
      fromBrowser: sender.fromBrowser ?? Boolean(sender.ip || sender.userAgent),
      platform: scope.platform ?? '',
    })
    const properties = JSON.stringify(kept)
    if (Buffer.byteLength(properties) > MAX_PROPERTIES_BYTES) {
      throw new PropertiesTooLargeError(event.event)
    }
    rows.push({
      org_id: scope.org_id,
      project_id: scope.project_id,
      source_id: scope.source_id ?? NO_SOURCE,
      uuid: event.uuid ?? uuidv7(),
      timestamp: toClickHouseTime(eventTime(event.timestamp, received)),
      received_at: receivedAt,
      event: event.event,
      distinct_id: personId(scope.project_id, event.distinct_id ?? ''),
      session_id: event.session_id ?? '',
      properties,
      visitor_id: await visitorOf(scope, sender, browserId, ip, userAgent),
      ...pageFields(event.properties),
      ...screenFields(event),
      browser: client.browser,
      os,
      device,
      country: sender.country,
      // A page loaded by an HTTP library is a bot; an event sent by one is a
      // server or an app reporting what happened.
      is_bot: client.isBot || (client.isLibrary && PAGE_EVENTS.has(event.event)) ? 1 : 0,
    })
  }
  return rows
}
