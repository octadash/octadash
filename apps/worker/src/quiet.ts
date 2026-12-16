import type { EventRhythm } from '@octadash/db'
import type { HeardService } from '@octadash/queue'

/**
 * "Products stopped together": products that send events steadily and went
 * quiet at the same time. One product going quiet is its own business (Key
 * event stopped, Service went quiet, Page views dropped say why); several at
 * once point to what they share: the ingest, the network between them and
 * Octadash, a key rotated everywhere, an SDK release.
 */

export interface QuietProduct {
  projectId: string
  /** When its last event reached the worker. */
  last: Date
}

export interface OrgQuiet {
  orgId: string
  /** Steady products now quiet, the first to stop first. */
  quiet: QuietProduct[]
  /** Steady products of the organization, quiet or not. */
  steady: number
}

/**
 * Minutes a product must be silent before it counts as quiet: `silence`, or
 * three of its usual gaps between events over the day before when that is
 * longer (a product with 48 events a day sends one every half hour).
 */
export function quietAfter(events: number, silence: number): number {
  if (events <= 0) return Number.POSITIVE_INFINITY
  return Math.max(silence, Math.ceil((3 * 24 * 60) / events))
}

/**
 * The steady products of each organization that are quiet now. A product is
 * steady when it sent events in at least `hours` of the 24 hours before the
 * last hour; arrivals come from the worker as it writes events.
 */
export function findQuiet(
  heard: HeardService[],
  rhythms: EventRhythm[],
  paramsOf: (orgId: string) => Record<string, number>,
  at: Date,
): OrgQuiet[] {
  const lastOf = new Map(heard.map((h) => [h.projectId, h.at]))
  const byOrg = new Map<string, OrgQuiet>()
  for (const rhythm of rhythms) {
    const params = paramsOf(rhythm.orgId)
    if (rhythm.hours < (params.steady ?? 20)) continue
    const org = byOrg.get(rhythm.orgId) ?? { orgId: rhythm.orgId, quiet: [], steady: 0 }
    byOrg.set(rhythm.orgId, org)
    org.steady += 1
    const last = lastOf.get(rhythm.projectId)
    // Steady yesterday but not heard since the worker started marking: no
    // arrival to measure from, so it is not judged.
    if (!last) continue
    const silent = (at.getTime() - last.getTime()) / 60_000
    if (silent >= quietAfter(rhythm.events, params.silence ?? 30)) {
      org.quiet.push({ projectId: rhythm.projectId, last })
    }
  }
  for (const org of byOrg.values()) org.quiet.sort((a, b) => a.last.getTime() - b.last.getTime())
  return [...byOrg.values()]
}

/** How many of the products an open signal named have not sent an event since it opened. */
export function stillQuiet(listed: string[], heard: HeardService[], startedAt: Date): number {
  const lastOf = new Map(heard.map((h) => [h.projectId, h.at]))
  return listed.filter((id) => {
    const last = lastOf.get(id)
    return !last || last <= startedAt
  }).length
}
