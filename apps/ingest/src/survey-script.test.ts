import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { SURVEY_SCRIPT } from './survey-script'

describe('survey script', () => {
  it('is plain JavaScript that does nothing without the browser script', () => {
    expect(() => new Function(SURVEY_SCRIPT)).not.toThrow()
    const window: Record<string, unknown> = {}
    runInNewContext(SURVEY_SCRIPT, { window, document: { body: {} } })
    expect(window).toEqual({})
  })

  it('sends with PostHog names and keeps only what it shows in localStorage', () => {
    for (const name of ['survey shown', 'survey dismissed', 'survey sent']) {
      expect(SURVEY_SCRIPT).toContain(`'${name}'`)
    }
    expect(SURVEY_SCRIPT).toContain('$survey_response_1')
    expect(SURVEY_SCRIPT).toContain("'octadash_s'")
    expect(SURVEY_SCRIPT.length).toBeLessThan(10_000)
  })
})
