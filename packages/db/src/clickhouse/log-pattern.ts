import { createHash } from 'node:crypto'

/**
 * A line's pattern, computed the way ClickHouse does in PATTERN_SHAPE_SQL and
 * PATTERN_ID_SQL (log-query.ts), so a drop rule on a pattern at the ingest
 * leaves out exactly the lines `pattern:<id>` finds in Logs.
 */

const BLANKED = /[0-9a-fA-F]{8,}|[0-9]+/g

/** Numbers and hex ids blanked out, the first 200 characters (code points). */
export function patternShape(body: string): string {
  return Array.from(body.replace(BLANKED, '#')).slice(0, 200).join('')
}

/** The first 12 hex characters of the MD5 of the shape. */
export function patternId(body: string): string {
  return createHash('md5').update(patternShape(body), 'utf8').digest('hex').slice(0, 12)
}
