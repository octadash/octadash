import { createLogger } from '@octadash/core'
import type { SegmentedSurvey } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { refreshSurveyAudience } from './survey-audience'

const survey = (id: string): SegmentedSurvey => ({
  id,
  orgId: 'org',
  segment: { kind: 'did', event: 'paid', days: 30, times: 1, projectId: 'p' },
})

describe('refreshSurveyAudience', () => {
  it('writes the people of each segmented survey, and goes on past one that fails', async () => {
    const written = new Map<string, readonly string[]>()
    const count = await refreshSurveyAudience({
      listSurveys: async () => [survey('a'), survey('broken'), survey('c')],
      members: async (s) => {
        if (s.id === 'broken') throw new Error('ClickHouse is away')
        return [`${s.id}-1`, `${s.id}-2`]
      },
      write: async (id, people) => {
        written.set(id, people)
      },
      log: createLogger('test', 'silent'),
    })
    expect(count).toBe(2)
    expect([...written]).toEqual([
      ['a', ['a-1', 'a-2']],
      ['c', ['c-1', 'c-2']],
    ])
  })
})
