import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'

/**
 * Answers to in-app surveys, read from the events the survey script sends
 * (`survey shown`, `survey dismissed`, `survey sent` with `$survey_id`,
 * `$survey_response` and `$survey_response_1`; see surveys.ts). The surveys
 * themselves live in Postgres; these queries take their ids. Bots are left out.
 */

export interface SurveyScope {
  orgId: string
  projectIds: string[]
  surveyIds: string[]
  from: Date
  to: Date
}

export interface SurveyStats {
  surveyId: string
  shown: number
  dismissed: number
  /** Answers sent. */
  sent: number
  /** Answers by score (0 to 10, or 1 to 5), only those with a score. */
  scores: Record<number, number>
}

export interface SurveyComment {
  surveyId: string
  at: Date
  /** The score that came with the comment; null for a feedback. */
  score: number | null
  text: string
  /** The page it was sent from. */
  path: string
}

export interface SurveyResults {
  stats: SurveyStats[]
  /** The latest texts: feedback and the comments that came with a score. */
  comments: SurveyComment[]
}

/** Score of a `survey sent`, whether the SDK sent a number or a string ("9"). */
const SCORE = `round(toFloat64OrNull(trim(BOTH '"' FROM JSONExtractRaw(properties, '$survey_response'))))`
const SURVEY = `JSONExtractString(properties, '$survey_id')`
const WHERE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
  AND event IN ('survey shown', 'survey dismissed', 'survey sent') AND is_bot = 0
  AND ${SURVEY} IN {surveys:Array(String)}`

export async function surveyResults(
  client: ClickHouseClient,
  scope: SurveyScope,
  comments = 50,
): Promise<SurveyResults> {
  const results: SurveyResults = { stats: [], comments: [] }
  if (scope.projectIds.length === 0 || scope.surveyIds.length === 0) return results
  const query_params = {
    org: scope.orgId,
    projects: scope.projectIds,
    surveys: scope.surveyIds,
    from: toClickHouseTime(scope.from),
    to: toClickHouseTime(scope.to),
    limit: comments,
  }
  const [counts, texts] = await Promise.all([
    client
      .query({
        query: `
          SELECT ${SURVEY} AS survey, event,
            if(event = 'survey sent', ${SCORE}, NULL) AS score,
            count() AS n
          FROM events
          WHERE ${WHERE}
          GROUP BY survey, event, score`,
        query_params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ survey: string; event: string; score: number | null; n: string }>()),
    client
      .query({
        query: `
          SELECT survey, at, score, if(comment != '', comment, response) AS text, path FROM (
            SELECT ${SURVEY} AS survey, timestamp AS at, path, ${SCORE} AS score,
              JSONExtractString(properties, '$survey_response') AS response,
              JSONExtractString(properties, '$survey_response_1') AS comment
            FROM events
            WHERE ${WHERE} AND event = 'survey sent'
          )
          WHERE comment != '' OR (response != '' AND score IS NULL)
          ORDER BY at DESC
          LIMIT {limit:UInt32}`,
        query_params,
        format: 'JSONEachRow',
      })
      .then((r) =>
        r.json<{ survey: string; at: string; score: number | null; text: string; path: string }>(),
      ),
  ])
  const bySurvey = new Map<string, SurveyStats>()
  for (const row of counts) {
    let stats = bySurvey.get(row.survey)
    if (!stats) {
      stats = { surveyId: row.survey, shown: 0, dismissed: 0, sent: 0, scores: {} }
      bySurvey.set(row.survey, stats)
    }
    const n = Number(row.n)
    if (row.event === 'survey shown') stats.shown += n
    else if (row.event === 'survey dismissed') stats.dismissed += n
    else {
      stats.sent += n
      if (row.score !== null) stats.scores[Number(row.score)] = n
    }
  }
  results.stats = [...bySurvey.values()]
  results.comments = texts.map((row) => ({
    surveyId: row.survey,
    at: new Date(`${row.at.replace(' ', 'T')}Z`),
    score: row.score === null ? null : Number(row.score),
    text: row.text,
    path: row.path,
  }))
  return results
}

export interface NpsSummary {
  /** Answers with a score from 0 to 10. */
  answers: number
  /** % of 9 and 10 minus % of 0 to 6, from -100 to 100; null with no answers. */
  nps: number | null
}

/** NPS from the answers by score; scores outside 0 to 10 are left out. */
export function npsOf(scores: Record<number, number>): NpsSummary {
  let answers = 0
  let promoters = 0
  let detractors = 0
  for (const [key, n] of Object.entries(scores)) {
    const score = Number(key)
    if (!Number.isInteger(score) || score < 0 || score > 10) continue
    answers += n
    if (score >= 9) promoters += n
    else if (score <= 6) detractors += n
  }
  return {
    answers,
    nps: answers === 0 ? null : Math.round(((promoters - detractors) / answers) * 100),
  }
}

export interface CsatSummary {
  answers: number
  /** Average score, 1 to 5; null with no answers. */
  average: number | null
  /** % of 4 and 5; null with no answers. */
  satisfied: number | null
}

/** CSAT from the answers by score; scores outside 1 to 5 are left out. */
export function csatOf(scores: Record<number, number>): CsatSummary {
  let answers = 0
  let sum = 0
  let satisfied = 0
  for (const [key, n] of Object.entries(scores)) {
    const score = Number(key)
    if (!Number.isInteger(score) || score < 1 || score > 5) continue
    answers += n
    sum += score * n
    if (score >= 4) satisfied += n
  }
  if (answers === 0) return { answers, average: null, satisfied: null }
  return {
    answers,
    average: Math.round((sum / answers) * 100) / 100,
    satisfied: Math.round((satisfied / answers) * 100),
  }
}

/** Answers by score of some NPS surveys, per product, in two windows. */
export interface NpsWindows {
  projectId: string
  recent: Record<number, number>
  before: Record<number, number>
}

/**
 * The NPS answers of each product in the `days` days before `now` and the
 * `days` before those, for the signal that says it dropped.
 */
export async function npsWindows(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  surveyIds: string[],
  now: Date,
  days = 30,
): Promise<NpsWindows[]> {
  if (projectIds.length === 0 || surveyIds.length === 0) return []
  const middle = new Date(now.getTime() - days * 86_400_000)
  const rows = await client
    .query({
      query: `
        SELECT project_id, timestamp >= {middle:DateTime64(3, 'UTC')} AS recent, score, count() AS n
        FROM (
          SELECT project_id, timestamp, ${SCORE} AS score
          FROM events
          WHERE ${WHERE} AND event = 'survey sent'
        )
        WHERE score IS NOT NULL
        GROUP BY project_id, recent, score`,
      query_params: {
        org: orgId,
        projects: projectIds,
        surveys: surveyIds,
        from: toClickHouseTime(new Date(middle.getTime() - days * 86_400_000)),
        to: toClickHouseTime(now),
        middle: toClickHouseTime(middle),
      },
      format: 'JSONEachRow',
    })
    .then((r) => r.json<{ project_id: string; recent: number; score: number; n: string }>())
  const byProject = new Map<string, NpsWindows>()
  for (const row of rows) {
    let windows = byProject.get(row.project_id)
    if (!windows) {
      windows = { projectId: row.project_id, recent: {}, before: {} }
      byProject.set(row.project_id, windows)
    }
    const side = Number(row.recent) ? windows.recent : windows.before
    side[Number(row.score)] = (side[Number(row.score)] ?? 0) + Number(row.n)
  }
  return [...byProject.values()]
}
