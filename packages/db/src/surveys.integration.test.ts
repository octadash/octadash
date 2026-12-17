import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createProject, findIngestKey } from './projects'
import { deleteSegment, saveSegment } from './segments'
import { createSource } from './sources'
import {
  deleteSurvey,
  getSurvey,
  listSegmentedSurveys,
  listSurveys,
  MAX_SURVEYS,
  SurveyError,
  saveSurvey,
  setSurveyActive,
} from './surveys'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000005e7'
const other = '00000000-0000-4000-8000-0000000005e8'

describe.skipIf(!url)('surveys (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clean = async () => {
    await db.deleteFrom('project').where('org_id', 'in', [org, other]).execute()
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('keeps surveys per product and gives the active ones to the ingest', async () => {
    const shop = await createProject(db, org, { name: 'Shop' })
    const site = await createSource(db, org, shop.id, {
      name: 'Site',
      platform: 'nextjs',
      areas: ['traffic'],
    })
    const key = site?.public_key ?? ''
    expect((await findIngestKey(db, key))?.surveys).toBeNull()

    const nps = await saveSurvey(
      db,
      org,
      shop.id,
      { kind: 'nps', question: 'Recommend us?', afterDays: 7 },
      null,
    )
    const box = await saveSurvey(
      db,
      org,
      shop.id,
      { kind: 'feedback', question: 'Ideas?', active: true },
      null,
    )
    expect((await findIngestKey(db, key))?.surveys).toEqual([
      {
        id: box,
        kind: 'feedback',
        question: 'Ideas?',
        after_days: 0,
        options: [],
        page: null,
        segment: null,
      },
    ])
    expect(await setSurveyActive(db, other, nps ?? '', true)).toBe(false)
    expect(await setSurveyActive(db, org, nps ?? '', true)).toBe(true)
    expect((await findIngestKey(db, key))?.surveys?.map((s) => s.id)).toEqual([nps, box])

    expect(
      await saveSurvey(db, org, shop.id, { kind: 'csat', question: 'Happy?' }, null, nps ?? ''),
    ).toBe(nps)
    expect(await getSurvey(db, org, nps ?? '')).toMatchObject({
      kind: 'csat',
      question: 'Happy?',
      afterDays: 0,
      active: false,
    })
    expect(await getSurvey(db, other, nps ?? '')).toBeNull()

    for (let i = (await listSurveys(db, org, [shop.id])).length; i < MAX_SURVEYS; i++) {
      await saveSurvey(db, org, shop.id, { kind: 'nps', question: `Q${i}` }, null)
    }
    await expect(
      saveSurvey(db, org, shop.id, { kind: 'nps', question: 'One more' }, null),
    ).rejects.toBeInstanceOf(SurveyError)

    // A page and a segment of the same product; deleting the segment turns the survey off.
    const paying = await saveSegment(
      db,
      org,
      shop.id,
      { name: 'Paying', rule: { kind: 'did', event: 'paid', days: 30, times: 1 } },
      null,
    )
    const elsewhere = await createProject(db, org, { name: 'Elsewhere' })
    const theirs = await saveSegment(
      db,
      org,
      elsewhere.id,
      { name: 'Theirs', rule: { kind: 'did', event: 'paid', days: 30, times: 1 } },
      null,
    )
    const choice = {
      kind: 'choice' as const,
      question: 'What stopped you?',
      options: ['Price', 'Features'],
      page: '/pricing*',
      active: true,
    }
    await expect(
      saveSurvey(db, org, shop.id, { ...choice, segmentId: theirs ?? '' }, null, nps ?? ''),
    ).rejects.toBeInstanceOf(SurveyError)
    await saveSurvey(db, org, shop.id, { ...choice, segmentId: paying }, null, nps ?? '')
    expect((await findIngestKey(db, key))?.surveys?.[0]).toEqual({
      id: nps,
      kind: 'choice',
      question: 'What stopped you?',
      after_days: 0,
      options: ['Price', 'Features'],
      page: '/pricing*',
      segment: paying,
    })
    expect((await listSegmentedSurveys(db)).filter((s) => s.orgId === org)).toEqual([
      {
        id: nps,
        orgId: org,
        segment: { kind: 'did', event: 'paid', days: 30, times: 1, projectId: shop.id },
      },
    ])
    expect(await deleteSegment(db, org, paying ?? '')).toBe(true)
    expect(await getSurvey(db, org, nps ?? '')).toMatchObject({ active: false, segmentId: null })

    expect(await deleteSurvey(db, other, box ?? '')).toBe(false)
    expect(await deleteSurvey(db, org, box ?? '')).toBe(true)
    expect(await listSurveys(db, org, [shop.id])).toHaveLength(MAX_SURVEYS - 1)
  })
})
