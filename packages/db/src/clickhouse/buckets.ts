/** Charts cut time in hours (a day or a week) or days (a month and longer). */
export type Bucket = 'hour' | 'day'

/** Times come back as ISO 8601 in UTC, whatever zone a bucket was cut in. */
export const ISO_TIMES = { date_time_output_format: 'iso' } as const

/** Start of a bucket in a time zone, and the step from one bucket to the next. */
export function bucketSql(bucket: Bucket) {
  return {
    start: bucket === 'hour' ? 'toStartOfHour' : 'toStartOfDay',
    step: bucket === 'hour' ? 'INTERVAL 1 HOUR' : 'INTERVAL 1 DAY',
  }
}

/** Milliseconds a time zone is ahead of UTC at an instant. */
function offsetAt(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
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

/** The start of the hour or day an instant is in, in a time zone. */
function startOf(at: number, bucket: Bucket, timeZone: string): number {
  const size = bucket === 'hour' ? 3_600_000 : 86_400_000
  const local = at + offsetAt(at, timeZone)
  const floor = local - (((local % size) + size) % size)
  // The offset at the start can differ from the one at `at` (a day that
  // changes the clocks): take the one in force at the start.
  const guess = floor - offsetAt(at, timeZone)
  return floor - offsetAt(guess, timeZone)
}

/**
 * Every bucket start of a period, cut in its time zone, so days follow local
 * midnight and change length with daylight saving time. From the start of the
 * bucket `from` is in, up to (not including) `to`, as ClickHouse's
 * `WITH FILL ... STEP` gives them; worked out here, not asked of ClickHouse.
 */
export function bucketTimes(
  period: { from: Date; to: Date; timeZone?: string },
  bucket: Bucket,
): Date[] {
  const timeZone = period.timeZone ?? 'UTC'
  const end = period.to.getTime()
  const out: Date[] = []
  let at = startOf(period.from.getTime(), bucket, timeZone)
  while (at < end) {
    out.push(new Date(at))
    // An hour is always 3,600 s; the next day starts at the next local
    // midnight, 23 to 25 hours later.
    at = bucket === 'hour' ? at + 3_600_000 : startOf(at + 36 * 3_600_000, 'day', timeZone)
  }
  return out
}
