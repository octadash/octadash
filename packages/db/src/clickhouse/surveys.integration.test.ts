import { afterAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { type EventRow, insertEvents, NO_SOURCE, toClickHouseTime } from './events'
import { npsByWeek, npsOf, npsWindows, surveyResults } from './surveys'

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
    const pick = crypto.randomUUID()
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
      row('survey sent', { $survey_id: pick, $survey_response: 'Price' }),
      row('survey sent', { $survey_id: pick, $survey_response: 'Price' }),
      row('survey sent', { $survey_id: pick, $survey_response: '2' }),
    ])
    const results = await surveyResults(client, {
      orgId: org,
      projectIds: [project],
      surveyIds: [nps, box, pick],
      choiceIds: [pick],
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
      options: {},
    })
    // Options are counted as text, even one that looks like a score, and are no comments.
    expect(byId.get(pick)).toMatchObject({ sent: 3, scores: {}, options: { Price: 2, '2': 1 } })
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

  it('groups NPS answers by week, from Monday', async () => {
    const project = crypto.randomUUID()
    const nps = crypto.randomUUID()
    const at = (iso: string, score: number): EventRow => ({
      org_id: org,
      project_id: project,
      source_id: NO_SOURCE,
      uuid: crypto.randomUUID(),
      timestamp: toClickHouseTime(new Date(iso)),
      received_at: toClickHouseTime(new Date(iso)),
      event: 'survey sent',
      distinct_id: '',
      session_id: crypto.randomUUID(),
      properties: JSON.stringify({ $survey_id: nps, $survey_response: score }),
      visitor_id: crypto.randomUUID(),
      path: '/',
      is_bot: 0,
    })
    await insertEvents(client, [
      at('2026-11-30T09:00:00Z', 10),
      at('2026-12-06T22:00:00Z', 2),
      at('2026-12-07T08:00:00Z', 9),
    ])
    const weeks = await npsByWeek(client, {
      orgId: org,
      projectIds: [project],
      surveyIds: [nps],
      from: new Date('2026-11-01T00:00:00Z'),
      to: new Date('2026-12-31T00:00:00Z'),
    })
    expect(weeks.map((w) => [w.week.toISOString().slice(0, 10), w.scores])).toEqual([
      ['2026-11-30', { 10: 1, 2: 1 }],
      ['2026-12-07', { 9: 1 }],
    ])
  })
})
