/**
 * Maintenance windows on screen: the form speaks the organization's wall
 * clock (`2026-12-20T02:00` in its time zone), the database instants.
 */

export { instantToLocal, localToInstant } from '@octadash/db'

export type MaintenancePhase = 'now' | 'next' | 'past'

export function maintenancePhase(window: { startsAt: Date; endsAt: Date }, now: Date) {
  if (window.endsAt <= now) return 'past' as const
  return window.startsAt <= now ? ('now' as const) : ('next' as const)
}
