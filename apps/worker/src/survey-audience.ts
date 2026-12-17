import type { Logger } from '@octadash/core'
import type { SegmentedSurvey } from '@octadash/db'
import type { PgBoss } from 'pg-boss'

export const SURVEY_QUEUES = { audience: 'survey-audience' } as const

export interface SurveyAudienceDeps {
  listSurveys: () => Promise<SegmentedSurvey[]>
  members: (survey: SegmentedSurvey) => Promise<string[]>
  write: (surveyId: string, people: readonly string[]) => Promise<void>
  log: Logger
}

/**
 * Writes, for each active survey shown to a segment, the people in it, so the
 * ingest answers a page view with a Valkey lookup and never a query. A person
 * who joins the segment sees the survey within the next run (every 10 minutes).
 */
export async function refreshSurveyAudience(deps: SurveyAudienceDeps): Promise<number> {
  const surveys = await deps.listSurveys()
  let written = 0
  for (const survey of surveys) {
    try {
      await deps.write(survey.id, await deps.members(survey))
      written++
    } catch (err) {
      deps.log.warn({ err, survey: survey.id }, 'survey audience not written')
    }
  }
  return written
}

export async function registerSurveyJobs(boss: PgBoss, deps: SurveyAudienceDeps) {
  await boss.createQueue(SURVEY_QUEUES.audience, { policy: 'exclusive', expireInSeconds: 900 })
  await boss.schedule(SURVEY_QUEUES.audience, '*/10 * * * *')
  await boss.work(SURVEY_QUEUES.audience, async () => {
    await refreshSurveyAudience(deps)
  })
}
