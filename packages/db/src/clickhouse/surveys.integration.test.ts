import { afterAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { type EventRow, insertEvents, NO_SOURCE, toClickHouseTime } from './events'
import { npsOf, npsWindows, surveyResults } from './surveys'

const url = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000005c7'

describe.skipIf(!url)('surveys (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  afterAll(async () => {
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` }).catch(() => {})
    await client.close()
  })

  it('counts shows, dismissals and scores, and lists the latest comments', async () => {
    // A product of its own each run: identical inserts are dropped by ClickHouse.
    const project = crypto.randomUUID()
    const nps = crypto.randomUUID()
    const box = crypto.randomUUID()
    const from = new Date('2026-12-10T10:00:00Z')
    let n = 0
    const row = (
      event: string,
      properties: Record<string, unknown>,
      over: Partial<EventRow> = {},
    ): EventRow => {
      n += 1
      const at = toClickHouseTime(new Date(from.getTime() + n * 60_000))
      return {
        org_id: org,
        project_id: project,
        source_id: NO_SOURCE,
        uuid: crypto.randomUUID(),
        timestamp: at,
        received_at: at,
        event,
        distinct_id: '',
        session_id: `s${n}`,
        properties: JSON.stringify(properties),
        visitor_id: `v${n}`,
        path: '/app',
        is_bot: 0,
        ...over,
      }
    }
    await insertEvents(client, [
      row('survey shown', { $survey_id: nps }),
      row('survey shown', { $survey_id: nps }),
      row('survey shown', { $survey_id: nps }),
      row('survey dismissed', { $survey_id: nps }),
      row('survey sent', { $survey_id: nps, $survey_response: 10 }),
      // PostHog sends the score as a string.
      row('survey sent', { $survey_id: nps, $survey_response: '3', $survey_response_1: 'Slow' }),
      row('survey shown', { $survey_id: box }),
      row('survey sent', { $survey_id: box, $survey_response: 'Dark mode, please' }),
      row('survey sent', { $survey_id: nps, $survey_response: 9 }, { is_bot: 1 }),
      row('survey sent', { $survey_id: crypto.randomUUID(), $survey_response: 1 }),
    ])
    const results = await surveyResults(client, {
      orgId: org,
      projectIds: [project],
      surveyIds: [nps, box],
      from,
      to: new Date(from.getTime() + 86_400_000),
    })
    const byId = new Map(results.stats.map((s) => [s.surveyId, s]))
    expect(byId.get(nps)).toEqual({
      surveyId: nps,
      shown: 3,
      dismissed: 1,
      sent: 2,
      scores: { 10: 1, 3: 1 },
    })
    expect(npsOf(byId.get(nps)?.scores ?? {}).nps).toBe(0)
    expect(byId.get(box)).toMatchObject({ shown: 1, sent: 1, scores: {} })
    expect(results.comments.map((c) => [c.surveyId, c.score, c.text, c.path])).toEqual([
      [box, null, 'Dark mode, please', '/app'],
      [nps, 3, 'Slow', '/app'],
    ])

    const windows = await npsWindows(
      client,
      org,
      [project],
      [nps],
      new Date(from.getTime() + 86_400_000),
    )
    expect(windows).toEqual([{ projectId: project, recent: { 10: 1, 3: 1 }, before: {} }])
  })
})
