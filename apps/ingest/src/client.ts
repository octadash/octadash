/**
 * `client`: where the person did the action (web, ios, android, extension,
 * mcp, api, desktop). One name for every product, so Product usage splits and
 * filters any product the same way. The value is free, but kept in one shape:
 * lower case, letters, digits, dots and dashes, and the usual other names for
 * the same place folded into one ("iOS", "iphone" are ios; "browser" is web).
 *
 * When the event does not say, the ingest says it only where the sender is
 * clear, and marks it with `$client_inferred`:
 * 1. the PostHog library that sent it (`$lib`);
 * 2. a browser extension's page (its Origin is chrome-extension://...);
 * 3. a browser (the request carried an Origin or a Referer);
 * 4. the source's platform: a server SDK is api, an app goes by `$os`.
 * Otherwise the event has no `client`, and Product usage shows it as "not said".
 */

export const CLIENT_PROPERTY = 'client'
export const CLIENT_INFERRED = '$client_inferred'
export const CLIENT_SENT = '$client_sent'

/** The values the docs suggest, in the order the panel lists them. */
export const SUGGESTED_CLIENTS = [
  'web',
  'ios',
  'android',
  'desktop',
  'extension',
  'mcp',
  'api',
] as const

const MAX_LENGTH = 32

const ALIASES: Record<string, string> = {
  browser: 'web',
  website: 'web',
  site: 'web',
  webapp: 'web',
  'web-app': 'web',
  iphone: 'ios',
  ipad: 'ios',
  ipados: 'ios',
  'ios-app': 'ios',
  'android-app': 'android',
  server: 'api',
  backend: 'api',
  'server-side': 'api',
  'browser-extension': 'extension',
  'chrome-extension': 'extension',
  'firefox-extension': 'extension',
  'safari-extension': 'extension',
  'desktop-app': 'desktop',
  electron: 'desktop',
  tauri: 'desktop',
}

/** One shape for a value an app sent; empty when nothing is left of it. */
export function normalizeClient(value: unknown): string {
  if (typeof value !== 'string') return ''
  const shaped = value
    .trim()
    .toLowerCase()
    .replace(/[\s_/]+/g, '-')
    .replace(/[^a-z0-9.-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, MAX_LENGTH)
    .replace(/[-.]+$/, '')
  return ALIASES[shaped] ?? shaped
}

/** PostHog's `$lib`, as the place it runs; null when it can be more than one. */
function fromLib(lib: string, os: string): string | null {
  if (lib === 'web') return 'web'
  if (lib === 'posthog-ios') return 'ios'
  if (lib === 'posthog-android') return 'android'
  if (lib === 'posthog-react-native' || lib === 'posthog-flutter') return fromOs(os)
  if (/^posthog-(node|python|ruby|php|go|java|dotnet|elixir|rust)/.test(lib)) return 'api'
  return null
}

function fromOs(os: string): string | null {
  const v = os.toLowerCase()
  if (v === 'ios' || v === 'ipados') return 'ios'
  if (v === 'android') return 'android'
  return null
}

const SERVER_PLATFORMS = new Set(['node', 'python', 'dotnet', 'java', 'go', 'php', 'ruby'])
const APP_PLATFORMS = new Set(['mobile', 'react-native'])

export interface ClientHints {
  /** The `$lib` property, when a PostHog SDK sent the event. */
  lib: string
  /** `$os`, or the system the request's user agent names. */
  os: string
  /** The request's Origin header. */
  origin: string
  /** The request came from a browser (it carried an Origin or a Referer). */
  fromBrowser: boolean
  /** The source's platform, when the key belongs to one. */
  platform: string
}

/** Where the event came from when it does not say; null when the ingest cannot tell. */
export function inferClient(hints: ClientHints): string | null {
  const lib = fromLib(hints.lib, hints.os)
  if (lib) return lib
  if (/^(chrome|moz|safari-web)-extension:/i.test(hints.origin)) return 'extension'
  if (hints.fromBrowser) return 'web'
  if (SERVER_PLATFORMS.has(hints.platform)) return 'api'
  if (APP_PLATFORMS.has(hints.platform)) return fromOs(hints.os)
  return null
}

/**
 * The event's properties with `client` in its one shape, or inferred and
 * marked when it was missing. A value changed to fit the shape, or one that
 * could not fit (a number, only symbols), stays as sent in `$client_sent`:
 * nothing the app sent is lost.
 */
export function withClient(
  properties: Record<string, unknown>,
  hints: ClientHints,
): Record<string, unknown> {
  const raw = properties[CLIENT_PROPERTY]
  const sent = normalizeClient(raw)
  const { [CLIENT_PROPERTY]: _raw, ...rest } = properties
  const same = typeof raw === 'string' && raw.trim().toLowerCase() === sent
  const kept = raw === undefined || raw === null || raw === '' || same ? {} : { [CLIENT_SENT]: raw }
  if (sent) return { ...rest, ...kept, [CLIENT_PROPERTY]: sent }
  const inferred = inferClient(hints)
  return inferred
    ? { ...rest, ...kept, [CLIENT_PROPERTY]: inferred, [CLIENT_INFERRED]: true }
    : { ...rest, ...kept }
}
