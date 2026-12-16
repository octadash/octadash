import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import { type SegmentFilter, segmentRuleOf } from './segments'

/**
 * In-app surveys. The browser script shows them; the answers come back as
 * events with PostHog's names, so a product that used PostHog surveys keeps
 * its history readable:
 *
 * - `survey shown`, `survey dismissed`: `$survey_id`.
 * - `survey sent`: `$survey_id`, `$survey_response` (the score, the option
 *   chosen or the text of a feedback) and `$survey_response_1` (the optional
 *   comment of a score).
 *
 * Kinds:
 * - `nps`: "how likely to recommend", 0 to 10. Shown once per person, at least
 *   `after_days` days after their first visit.
 * - `csat`: "how satisfied", 1 to 5. Same rule.
 * - `feedback`: a button on every page that opens a free text box; the page
 *   goes with the text. `after_days` does not apply.
 * - `choice`: one of 2 to 6 options, shown like NPS and CSAT.
 *
 * Any kind can be limited to a page (`page`, `*` for any part, as goals) and
 * to the people of a segment (`segmentId`): the worker keeps the segment's
 * people in Valkey and the ingest lists the survey only to them.
 */
export const SURVEY_KINDS = ['nps', 'csat', 'feedback', 'choice'] as const
export type SurveyKind = (typeof SURVEY_KINDS)[number]

/** Surveys a product can have, active or not. */
export const MAX_SURVEYS = 10
export const MAX_SURVEY_QUESTION = 200
export const MAX_SURVEY_AFTER_DAYS = 365
export const MAX_SURVEY_OPTIONS = 6
export const MAX_SURVEY_OPTION = 80
export const MAX_SURVEY_PAGE = 200

/** The events the script sends for a survey. */
export const SURVEY_EVENTS = {
  shown: 'survey shown',
  dismissed: 'survey dismissed',
  sent: 'survey sent',
} as const

export interface Survey {
  id: string
  projectId: string
  kind: SurveyKind
  question: string
  afterDays: number
  active: boolean
  /** The answers of a `choice` survey, in order; empty for the other kinds. */
  options: string[]
  /** Only on this path (`*` for any part); null on every page. */
  page: string | null
  /** Only for the people of this segment; null for everyone. */
  segmentId: string | null
  createdAt: Date
}

/** What the browser script gets for an active survey. */
export interface ScriptSurvey {
  id: string
  kind: SurveyKind
  question: string
  after_days: number
  options: string[]
  page: string | null
  /** The segment it is for. The ingest checks it and never sends it to the browser. */
  segment?: string | null
}

export interface SurveyInput {
  kind: SurveyKind
  question: string
  afterDays?: number
  active?: boolean
  options?: string[]
  page?: string | null
  segmentId?: string | null
}

export class SurveyError extends Error {
  constructor(
    readonly code: 'question' | 'kind' | 'after_days' | 'too_many' | 'options' | 'page' | 'segment',
    message: string,
  ) {
    super(message)
  }
}

/** The input checked and trimmed; throws a SurveyError saying what is wrong. */
export function surveyInputOf(input: SurveyInput): Required<SurveyInput> {
  if (!SURVEY_KINDS.includes(input.kind)) {
    throw new SurveyError('kind', 'The kind is nps, csat, choice or feedback.')
  }
  const question = (input.question ?? '').replace(/\s+/g, ' ').trim()
  if (!question || question.length > MAX_SURVEY_QUESTION) {
    throw new SurveyError(
      'question',
      `A survey needs a question of up to ${MAX_SURVEY_QUESTION} characters.`,
    )
  }
  const afterDays = input.kind === 'feedback' ? 0 : (input.afterDays ?? 0)
  if (!Number.isInteger(afterDays) || afterDays < 0 || afterDays > MAX_SURVEY_AFTER_DAYS) {
    throw new SurveyError(
      'after_days',
      `Days after the first visit go from 0 to ${MAX_SURVEY_AFTER_DAYS}.`,
    )
  }
  const options =
    input.kind === 'choice'
      ? (input.options ?? []).map((o) => String(o).replace(/\s+/g, ' ').trim()).filter(Boolean)
      : []
  if (
    input.kind === 'choice' &&
    (options.length < 2 ||
      options.length > MAX_SURVEY_OPTIONS ||
      options.some((o) => o.length > MAX_SURVEY_OPTION) ||
      new Set(options.map((o) => o.toLowerCase())).size !== options.length)
  ) {
    throw new SurveyError(
      'options',
      `A choice survey needs 2 to ${MAX_SURVEY_OPTIONS} different options of up to ${MAX_SURVEY_OPTION} characters.`,
    )
  }
  const page = (input.page ?? '').trim() || null
  if (
    page &&
    (!page.startsWith('/') ||
      page.length > MAX_SURVEY_PAGE ||
      /\s/.test(page) ||
      /^\/\*+$/.test(page))
  ) {
    throw new SurveyError(
      'page',
      'A page is a path that starts with / (such as /pricing or /docs/*), up to 200 characters.',
    )
  }
  return {
    kind: input.kind,
    question,
    afterDays,
    active: input.active ?? false,
    options,
    page,
    segmentId: input.segmentId || null,
  }
}

/**
 * Whether a survey's page matches a path: the whole path, `*` standing for
 * any part (slashes too), as goals. No page matches every path.
 */
export function surveyPageMatches(page: string | null, path: string): boolean {
  if (!page) return true
  const pattern = page
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${pattern}$`).test(path)
}

type Row = {
  id: string
  project_id: string
  kind: SurveyKind
  question: string
  after_days: number
  active: boolean
  options: string[]
  page: string | null
  segment_id: string | null
  created_at: Date
}

const COLUMNS = [
  'id',
  'project_id',
  'kind',
  'question',
  'after_days',
  'active',
  'options',
  'page',
  'segment_id',
  'created_at',
] as const

const toSurvey = (row: Row): Survey => ({
  id: row.id,
  projectId: row.project_id,
  kind: row.kind,
  question: row.question,
  afterDays: row.after_days,
  active: row.active,
  options: row.options ?? [],
  page: row.page,
  segmentId: row.segment_id,
  createdAt: new Date(row.created_at),
})

/** The surveys of some products, oldest first. */
export async function listSurveys(db: Db, orgId: string, projectIds: string[]): Promise<Survey[]> {
  if (projectIds.length === 0) return []
  const rows = await db
    .selectFrom('survey')
    .select(COLUMNS)
    .where('org_id', '=', orgId)
    .where('project_id', 'in', projectIds)
    .orderBy('created_at')
    .execute()
  return rows.map(toSurvey)
}

export async function getSurvey(db: Db, orgId: string, id: string): Promise<Survey | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const row = await db
    .selectFrom('survey')
    .select(COLUMNS)
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? toSurvey(row) : null
}

/**
 * Creates a survey, or changes it when `id` is given. Returns its id, or null
 * when `id` is not a survey of that product. Throws a SurveyError when the
 * input makes no sense or the product already has MAX_SURVEYS.
 */
export async function saveSurvey(
  db: Db,
  orgId: string,
  projectId: string,
  input: SurveyInput,
  userId: string | null,
  id?: string,
): Promise<string | null> {
  const clean = surveyInputOf(input)
  if (clean.segmentId) {
    const segment = await db
      .selectFrom('segment')
      .select('id')
      .where('id', '=', clean.segmentId)
      .where('org_id', '=', orgId)
      .where('project_id', '=', projectId)
      .executeTakeFirst()
    if (!segment) throw new SurveyError('segment', 'The segment is not one of this product.')
  }
  const values = {
    kind: clean.kind,
    question: clean.question,
    after_days: clean.afterDays,
    active: clean.active,
    options: clean.options,
    page: clean.page,
    segment_id: clean.segmentId,
  }
  if (id) {
    const result = await db
      .updateTable('survey')
      .set({ ...values, updated_at: new Date() })
      .where('id', '=', id)
      .where('org_id', '=', orgId)
      .where('project_id', '=', projectId)
      .executeTakeFirst()
    return result.numUpdatedRows > 0n ? id : null
  }
  const { count } = await db
    .selectFrom('survey')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('project_id', '=', projectId)
    .executeTakeFirstOrThrow()
  if (Number(count) >= MAX_SURVEYS) {
    throw new SurveyError('too_many', `A product has at most ${MAX_SURVEYS} surveys.`)
  }
  const created = uuidv7()
  await db
    .insertInto('survey')
    .values({ id: created, org_id: orgId, project_id: projectId, created_by: userId, ...values })
    .execute()
  return created
}

/** Turns a survey on or off. */
export async function setSurveyActive(
  db: Db,
  orgId: string,
  id: string,
  active: boolean,
): Promise<boolean> {
  const result = await db
    .updateTable('survey')
    .set({ active, updated_at: new Date() })
    .where('id', '=', id)
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  return result.numUpdatedRows > 0n
}

/** Deletes a survey. Its answers stay in the product's events. */
export async function deleteSurvey(db: Db, orgId: string, id: string): Promise<boolean> {
  const result = await db
    .deleteFrom('survey')
    .where('id', '=', id)
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  return result.numDeletedRows > 0n
}

/** An active survey shown only to a segment, with the rule the worker reads its people by. */
export interface SegmentedSurvey {
  id: string
  orgId: string
  segment: SegmentFilter
}

/** Every active survey shown to a segment, in every organization. */
export async function listSegmentedSurveys(db: Db): Promise<SegmentedSurvey[]> {
  const rows = await db
    .selectFrom('survey')
    .innerJoin('segment', 'segment.id', 'survey.segment_id')
    .select(['survey.id', 'survey.org_id', 'segment.project_id', 'segment.rule'])
    .where('survey.active', '=', true)
    .execute()
  return rows.flatMap((row) => {
    const rule = segmentRuleOf(row.rule)
    return rule
      ? [{ id: row.id, orgId: row.org_id, segment: { ...rule, projectId: row.project_id } }]
      : []
  })
}
