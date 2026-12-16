/**
 * Service levels over time, not over checks: how long a monitor (or a
 * product) was down in a period, from its outages, leaving out maintenance
 * windows and the time before the monitor existed.
 *
 * Intervals are `[start, end)` in milliseconds.
 */

export interface Interval {
  start: number
  end: number
}

/** Sorted, non-overlapping intervals that cover the same time as `list`. */
export function merge(list: Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start)
  const out: Interval[] = []
  for (const i of sorted) {
    const last = out.at(-1)
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end)
    else out.push({ ...i })
  }
  return out
}

/** `list` without the time in `cut` (both merged first). */
export function subtract(list: Interval[], cut: Interval[]): Interval[] {
  const holes = merge(cut)
  const out: Interval[] = []
  for (const piece of merge(list)) {
    let start = piece.start
    for (const h of holes) {
      if (h.end <= start || h.start >= piece.end) continue
      if (h.start > start) out.push({ start, end: h.start })
      start = Math.max(start, h.end)
      if (start >= piece.end) break
    }
    if (start < piece.end) out.push({ start, end: piece.end })
  }
  return out
}

/** `list` clipped to `[from, to)`. */
export function clip(list: Interval[], from: number, to: number): Interval[] {
  return list
    .map((i) => ({ start: Math.max(i.start, from), end: Math.min(i.end, to) }))
    .filter((i) => i.end > i.start)
}

export function total(list: Interval[]) {
  return merge(list).reduce((sum, i) => sum + i.end - i.start, 0)
}

export interface Level {
  /** Time that counts: the period after the monitor existed, minus maintenance. */
  countedMs: number
  downMs: number
  /** Separate stretches of downtime inside the period. */
  outages: number
  longestMs: number
  /** 0 to 100; null when no time counted. */
  availability: number | null
}

/**
 * The service level of one monitor or one product in `[from, to)`.
 * `outages` are its down stretches (an open one ends at `now`), `excluded`
 * the time that does not count (maintenance), `since` when it started being
 * watched.
 */
export function serviceLevel(input: {
  from: number
  to: number
  now: number
  since: number
  outages: { start: number; end: number | null }[]
  excluded: Interval[]
}): Level {
  const end = Math.min(input.to, input.now)
  const start = Math.max(input.from, input.since)
  if (end <= start) {
    return { countedMs: 0, downMs: 0, outages: 0, longestMs: 0, availability: null }
  }
  const excluded = clip(input.excluded, start, end)
  const counted = end - start - total(excluded)
  const down = subtract(
    clip(
      input.outages.map((o) => ({ start: o.start, end: o.end ?? input.now })),
      start,
      end,
    ),
    excluded,
  )
  const downMs = total(down)
  return {
    countedMs: counted,
    downMs,
    outages: down.length,
    longestMs: down.reduce((max, i) => Math.max(max, i.end - i.start), 0),
    availability: counted > 0 ? Math.max(0, ((counted - downMs) / counted) * 100) : null,
  }
}

/** Downtime a target allows in `countedMs`: 99.9% of 30 days is 43 min 12 s. */
export function budgetMs(target: number, countedMs: number) {
  return Math.round(((100 - target) / 100) * countedMs)
}

/**
 * A product is down while any of its monitors is down: the union of their
 * downtime, each without its own maintenance. Time counts from the first
 * monitor, minus windows on the whole product (`excluded`).
 */
export function productLevel(input: {
  from: number
  to: number
  now: number
  monitors: {
    since: number
    outages: { start: number; end: number | null }[]
    excluded: Interval[]
  }[]
  excluded: Interval[]
}): Level {
  const end = Math.min(input.to, input.now)
  const since = Math.min(...input.monitors.map((m) => m.since))
  const start = Math.max(input.from, since)
  if (input.monitors.length === 0 || end <= start) {
    return { countedMs: 0, downMs: 0, outages: 0, longestMs: 0, availability: null }
  }
  const down = merge(
    input.monitors.flatMap((m) =>
      subtract(
        clip(
          m.outages.map((o) => ({ start: o.start, end: o.end ?? input.now })),
          Math.max(start, m.since),
          end,
        ),
        [...m.excluded, ...input.excluded],
      ),
    ),
  )
  const counted = end - start - total(clip(input.excluded, start, end))
  const downMs = total(down)
  return {
    countedMs: counted,
    downMs,
    outages: down.length,
    longestMs: down.reduce((max, i) => Math.max(max, i.end - i.start), 0),
    availability: counted > 0 ? Math.max(0, ((counted - downMs) / counted) * 100) : null,
  }
}

/** How far a zone is ahead of UTC at an instant, in milliseconds. */
function offsetAt(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(at))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const local = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
  return local - Math.floor(at / 1000) * 1000
}

/** The instant a local day (`2026-12-01`) starts in `timeZone`. */
function localMidnight(day: string, timeZone: string) {
  const guess = Date.parse(`${day}T00:00:00Z`)
  const first = guess - offsetAt(guess, timeZone)
  return new Date(guess - offsetAt(first, timeZone))
}

export const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

/** `2026-12` → `2027-01` (or back with `step` -1). */
export function shiftMonth(month: string, step: number) {
  const [, y, m] = MONTH.exec(month) ?? []
  const index = Number(y) * 12 + Number(m) - 1 + step
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
}

/** The month `at` falls in, in `timeZone`: `2026-12`. */
export function monthOf(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' })
    .format(at)
    .slice(0, 7)
}

/** Where a local month starts and the next one starts. */
export function monthBounds(month: string, timeZone: string) {
  return {
    from: localMidnight(`${month}-01`, timeZone),
    to: localMidnight(`${shiftMonth(month, 1)}-01`, timeZone),
  }
}
