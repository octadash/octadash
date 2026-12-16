/**
 * Maintenance windows on screen: the form speaks the organization's wall
 * clock (`2026-12-20T02:00` in its time zone), the database instants.
 */

/** The wall clock of an instant in a time zone, as milliseconds read as UTC. */
function wallClock(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

/**
 * `2026-12-20T02:00` in a time zone, as an instant; null when it is not a
 * date and time. A time skipped by a clock change moves forward.
 */
export function localToInstant(value: string, timeZone: string): Date | null {
  if (!LOCAL.test(value)) return null
  const wanted = Date.parse(`${value}:00Z`)
  if (Number.isNaN(wanted)) return null
  let at = wanted - (wallClock(wanted, timeZone) - wanted)
  // Once more, for an offset that changes between the guess and the answer.
  at = wanted - (wallClock(at, timeZone) - at)
  return new Date(at)
}

/** An instant as the form's `2026-12-20T02:00` in a time zone. */
export function instantToLocal(date: Date, timeZone: string): string {
  return new Date(wallClock(date.getTime(), timeZone)).toISOString().slice(0, 16)
}

export type MaintenancePhase = 'now' | 'next' | 'past'

export function maintenancePhase(window: { startsAt: Date; endsAt: Date }, now: Date) {
  if (window.endsAt <= now) return 'past' as const
  return window.startsAt <= now ? ('now' as const) : ('next' as const)
}
