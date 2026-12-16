import type { ClickHouseClient } from '@clickhouse/client'
import type { SegmentFilter } from '../segments'
import { toClickHouseTime } from './events'

/**
 * The people of a segment, as the hash `events.distinct_id` keeps. One query
 * for every kind of rule, chosen by `segKind`, so the condition below is
 * plain text that every Product usage query and event alert can carry.
 */
const MEMBERS = `
  SELECT distinct_id FROM events
  WHERE {segKind:String} IN ('did', 'did_not')
    AND org_id = {org:UUID} AND project_id = {segProject:UUID}
    AND event = {segEvent:String} AND timestamp >= {segSince:DateTime64(3, 'UTC')}
    AND distinct_id != '' AND is_bot = 0
  GROUP BY distinct_id
  HAVING count() >= {segTimes:UInt32}
  UNION ALL
  SELECT person FROM (
    SELECT person,
      countIf(mapContains(set, {segProperty:String}) OR mapContains(set_once, {segProperty:String})) > 0 AS has,
      if(countIf(mapContains(set, {segProperty:String})) > 0,
        argMaxIf(set[{segProperty:String}], at, mapContains(set, {segProperty:String})),
        argMinIf(set_once[{segProperty:String}], at, mapContains(set_once, {segProperty:String}))) AS raw,
      if(startsWith(raw, '"'), JSONExtractString(raw), raw) AS v
    FROM person_updates
    WHERE {segKind:String} = 'property' AND org_id = {org:UUID} AND project_id = {segProject:UUID}
    GROUP BY person
  )
  WHERE has AND multiIf(
    {segOp:String} = 'set', 1,
    {segOp:String} = 'is', lower(v) = lower({segValue:String}),
    positionCaseInsensitive(v, {segValue:String}) > 0)`

/**
 * The segment condition for a query over `events`: true for everyone when no
 * segment is chosen (`segKind` = ''), else only the segment's people. "Did
 * not" is everyone the app identified minus those who did.
 */
export const IN_SEGMENT = `({segKind:String} = '' OR (distinct_id != ''
  AND (distinct_id IN (${MEMBERS})) = ({segKind:String} != 'did_not')))`

const NO_PROJECT = '00000000-0000-0000-0000-000000000000'

/** The parameters IN_SEGMENT reads; with null, the condition lets everyone through. */
export function segmentParams(segment: SegmentFilter | null | undefined, now = new Date()) {
  const behavior = segment && segment.kind !== 'property' ? segment : null
  const property = segment?.kind === 'property' ? segment : null
  return {
    segKind: segment?.kind ?? '',
    segProject: segment?.projectId ?? NO_PROJECT,
    segEvent: behavior?.event ?? '',
    segSince: toClickHouseTime(new Date(now.getTime() - (behavior?.days ?? 0) * 86_400_000)),
    segTimes: behavior?.kind === 'did' ? behavior.times : 1,
    segProperty: property?.property ?? '',
    segOp: property?.op ?? 'set',
    segValue: property?.value ?? '',
  }
}

/** How many people a segment holds now (identified people seen in the product for "did not"). */
export async function segmentSize(
  client: ClickHouseClient,
  orgId: string,
  segment: SegmentFilter,
  now = new Date(),
): Promise<number> {
  const since = new Date(now.getTime() - 90 * 86_400_000)
  const result = await client.query({
    query: `SELECT uniqExact(distinct_id) AS n FROM events
      WHERE org_id = {org:UUID} AND project_id = {segProject:UUID}
        AND timestamp >= {since:DateTime64(3, 'UTC')} AND distinct_id != '' AND is_bot = 0
        AND ${IN_SEGMENT}`,
    query_params: { org: orgId, since: toClickHouseTime(since), ...segmentParams(segment, now) },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ n: string }>()
  return Number(row?.n ?? 0)
}

/** The most people a survey shown to a segment reaches; past it, the first ones found. */
export const MAX_SEGMENT_MEMBERS = 200_000

/**
 * The hashes of a segment's people seen in the product in the last 90 days,
 * at most `limit`: who a survey for that segment may be shown to.
 */
export async function segmentMembers(
  client: ClickHouseClient,
  orgId: string,
  segment: SegmentFilter,
  now = new Date(),
  limit = MAX_SEGMENT_MEMBERS,
): Promise<string[]> {
  const since = new Date(now.getTime() - 90 * 86_400_000)
  const result = await client.query({
    query: `SELECT DISTINCT distinct_id AS id FROM events
      WHERE org_id = {org:UUID} AND project_id = {segProject:UUID}
        AND timestamp >= {since:DateTime64(3, 'UTC')} AND distinct_id != '' AND is_bot = 0
        AND ${IN_SEGMENT}
      LIMIT {limit:UInt32}`,
    query_params: {
      org: orgId,
      since: toClickHouseTime(since),
      limit,
      ...segmentParams(segment, now),
    },
    format: 'JSONEachRow',
  })
  return (await result.json<{ id: string }>()).map((row) => row.id)
}
