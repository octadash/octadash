/**
 * What a probe and the install say to each other. A probe is the same checks
 * run from another place: it reads the monitors from the ingest, checks them on
 * their own intervals and sends the results back. No Node imports: the ingest,
 * the worker and the probe all read these shapes.
 */

/** A monitor as a probe sees it: only what the check needs, never its product or name. */
export interface ProbeTarget {
  id: string
  kind: 'site' | 'health' | 'tcp' | 'udp'
  url: string
  interval_seconds: number
  timeout_seconds: number | null
  keyword: string | null
  keyword_absent: boolean
  payload: string | null
}

export interface ProbeTargets {
  /** Changes whenever the list does: the probe asks with If-None-Match. */
  version: string
  monitors: ProbeTarget[]
}

/** One check made by a probe. */
export interface ProbeResult {
  monitor_id: string
  /** Milliseconds since 1970, when the check started. */
  at: number
  up: boolean
  status: number | null
  duration_ms: number | null
  error: string | null
  ip: string | null
  /** What the server answered when it failed, as JSON (headers and the start of the body). */
  detail?: string | null
}

/** Results a probe sends at most per request. */
export const MAX_PROBE_RESULTS = 1000

/**
 * How many places must see a monitor down before it is down: one when it is
 * checked from one place, two of two or of three, a majority from four up.
 * More than one place agreeing keeps a network problem in one of them from
 * waking anyone.
 */
export function placesNeeded(active: number): number {
  if (active <= 1) return 1
  return Math.max(2, Math.floor(active / 2) + 1)
}
