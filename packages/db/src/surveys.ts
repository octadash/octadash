import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

/**
 * In-app surveys. The browser script shows them; the answers come back as
 * events with PostHog's names, so a product that used PostHog surveys keeps
 * its history readable:
 *
 * - `survey shown`, `survey dismissed`: `$survey_id`.
 * - `survey sent`: `$survey_id`, `$survey_response` (the score, or the text of
 *   a feedback) and `$survey_response_1` (the optional comment of a score).
 *
 * Kinds:
 * - `nps`: "how likely to recommend", 0 to 10. Shown once per person, at least
 *   `after_days` days after their first visit.
 * - `csat`: "how satisfied", 1 to 5. Same rule.
 * - `feedback`: a button on every page that opens a free text box; the page
 *   goes with the text. `after_days` does not apply.
 */
export const SURVEY_KINDS = ['nps', 'csat', 'feedback'] as const
export type SurveyKind = (typeof SURVEY_KINDS)[number]

/** Surveys a product can have, active or not. */
export const MAX_SURVEYS = 10
export const MAX_SURVEY_QUESTION = 200
export const MAX_SURVEY_AFTER_DAYS = 365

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
  createdAt: Date
}

/** What the browser script gets for an active survey. */
export interface ScriptSurvey {
  id: string
  kind: SurveyKind
  question: string
  after_days: number
}

export interface SurveyInput {
  kind: SurveyKind
  question: string
  afterDays?: number
  active?: boolean
}

export class SurveyError extends Error {
  constructor(
    readonly code: 'question' | 'kind' | 'after_days' | 'too_many',
    message: string,
  ) {
    super(message)
  }
}

/** The input checked and trimmed; throws a SurveyError saying what is wrong. */
export function surveyInputOf(input: SurveyInput): Required<SurveyInput> {
  if (!SURVEY_KINDS.includes(input.kind)) {
    throw new SurveyError('kind', 'The kind is nps, csat or feedback.')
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
  return { kind: input.kind, question, afterDays, active: input.active ?? false }
}

type Row = {
  id: string
  project_id: string
  kind: SurveyKind
  question: string
  after_days: number
  active: boolean
  created_at: Date
}

const COLUMNS = [
  'id',
  'project_id',
  'kind',
  'question',
  'after_days',
  'active',
  'created_at',
] as const

const toSurvey = (row: Row): Survey => ({
  id: row.id,
  projectId: row.project_id,
  kind: row.kind,
  question: row.question,
  afterDays: row.after_days,
  active: row.active,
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
  const values = {
    kind: clean.kind,
    question: clean.question,
    after_days: clean.afterDays,
    active: clean.active,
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
