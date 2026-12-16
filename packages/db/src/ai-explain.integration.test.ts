import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  deleteAiSetting,
  EXPLAIN_STALE_MS,
  explanationSpend,
  failExplanation,
  finishExplanation,
  getAiSetting,
  listExplanations,
  saveAiSetting,
  startExplanation,
} from './ai-explain'
import { createDb } from './client'
import { migrateToLatest } from './migrate'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000a1e01'
const incident = '00000000-0000-4000-8000-0000000a1e02'

describe.skipIf(!url)('AI explanations (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clean = async () => {
    await db.deleteFrom('incident_explanation').where('org_id', '=', org).execute()
    await db.deleteFrom('ai_setting').where('org_id', '=', org).execute()
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('needs a key the first time and keeps it when left blank', async () => {
    const input = { provider: 'openai' as const, model: 'gpt-6.2-sol', enabled: false }
    expect(await saveAiSetting(db, org, { ...input, apiKey: null }, 'u1')).toBe(false)
    expect(await saveAiSetting(db, org, { ...input, apiKey: 'sealed' }, 'u1')).toBe(true)
    expect(
      await saveAiSetting(
        db,
        org,
        { ...input, model: 'gpt-6.1-terra', apiKey: null, enabled: true },
        'u2',
      ),
    ).toBe(true)
    const saved = await getAiSetting(db, org)
    expect(saved).toMatchObject({
      apiKey: 'sealed',
      model: 'gpt-6.1-terra',
      enabled: true,
      updatedBy: 'u2',
    })
    await deleteAiSetting(db, org)
    expect(await getAiSetting(db, org)).toBeNull()
  })

  it('runs one at a time per emergency and adds up what they cost', async () => {
    const start = (now?: Date) =>
      startExplanation(
        db,
        { orgId: org, incidentId: incident, provider: 'openai', model: 'm', by: 'u1' },
        now,
      )
    const first = await start()
    expect(first).not.toBeNull()
    expect(await start()).toBeNull()
    await finishExplanation(db, first as string, {
      answer: { summary: 'ok', hypotheses: [], missing: [] },
      inputTokens: 1000,
      outputTokens: 200,
      costMicros: 4200,
    })
    const second = await start()
    expect(second).not.toBeNull()
    await failExplanation(db, second as string, 'key')
    const list = await listExplanations(db, org, incident)
    expect(list.map((e) => e.status)).toEqual(['failed', 'done'])
    expect(list[1]?.answer).toEqual({ summary: 'ok', hypotheses: [], missing: [] })
    expect(await explanationSpend(db, org, new Date(0))).toEqual({ count: 2, costMicros: 4200 })
  })

  it('reads one that never came back as failed, and lets a new one start', async () => {
    await db.deleteFrom('incident_explanation').where('org_id', '=', org).execute()
    const long = new Date(Date.now() - EXPLAIN_STALE_MS - 1000)
    const lost = await startExplanation(
      db,
      { orgId: org, incidentId: incident, provider: 'openai', model: 'm', by: null },
      long,
    )
    expect(lost).not.toBeNull()
    expect((await listExplanations(db, org, incident))[0]).toMatchObject({
      status: 'failed',
      error: 'lost',
    })
    expect(
      await startExplanation(db, {
        orgId: org,
        incidentId: incident,
        provider: 'openai',
        model: 'm',
        by: null,
      }),
    ).not.toBeNull()
  })
})
