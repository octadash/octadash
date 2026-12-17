/**
 * A signed-in session as Profile › Sessions shows it: the browser and system
 * from the user agent, never the token.
 */
export interface SessionRow {
  id: string
  browser: string
  os: string
  ip: string
  createdAt: Date
  /** The last time it was used (Better Auth refreshes it at most once a day). */
  lastSeen: Date
  current: boolean
}

const BROWSERS: [RegExp, string][] = [
  [/edg(e|a|ios)?\//i, 'Edge'],
  [/opr\/|opera/i, 'Opera'],
  [/samsungbrowser\//i, 'Samsung Internet'],
  [/firefox\/|fxios\//i, 'Firefox'],
  [/crios\/|chrome\/|chromium\//i, 'Chrome'],
  [/version\/[\d.]+.*safari\//i, 'Safari'],
]

const SYSTEMS: [RegExp, string][] = [
  [/windows nt/i, 'Windows'],
  [/iphone|ipad|ipod/i, 'iOS'],
  [/android/i, 'Android'],
  [/cros/i, 'ChromeOS'],
  [/mac os x|macintosh/i, 'macOS'],
  [/linux/i, 'Linux'],
]

/** "Chrome" and "macOS" from a user agent; empty when it says neither. */
export function browserAndSystem(userAgent: string | null | undefined) {
  const ua = userAgent ?? ''
  return {
    browser: BROWSERS.find(([re]) => re.test(ua))?.[1] ?? '',
    os: SYSTEMS.find(([re]) => re.test(ua))?.[1] ?? '',
  }
}

interface AuthSession {
  id: string
  userAgent?: string | null
  ipAddress?: string | null
  createdAt: Date | string
  updatedAt: Date | string
}

/** The sessions to list, this one first, then the most recently used. */
export function sessionRows(sessions: AuthSession[], currentId: string): SessionRow[] {
  return sessions
    .map((s) => ({
      id: s.id,
      ...browserAndSystem(s.userAgent),
      ip: s.ipAddress ?? '',
      createdAt: new Date(s.createdAt),
      lastSeen: new Date(s.updatedAt),
      current: s.id === currentId,
    }))
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) || b.lastSeen.getTime() - a.lastSeen.getTime(),
    )
}
