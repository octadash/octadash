import { describe, expect, it } from 'vitest'
import { csatOf, npsOf } from './clickhouse/surveys'
import { SurveyError, surveyInputOf, surveyPageMatches } from './surveys'

describe('surveyInputOf', () => {
  it('trims the question and drops the days of a feedback button', () => {
    expect(surveyInputOf({ kind: 'nps', question: '  Recommend\n us? ', afterDays: 7 })).toEqual({
      kind: 'nps',
      question: 'Recommend us?',
      afterDays: 7,
      active: false,
      options: [],
      page: null,
      segmentId: null,
    })
    expect(
      surveyInputOf({ kind: 'feedback', question: 'Ideas?', afterDays: 30, active: true }),
    ).toMatchObject({ kind: 'feedback', question: 'Ideas?', afterDays: 0, active: true })
  })

  it('keeps the options of a multiple choice question, and only there', () => {
    const choice = { kind: 'choice' as const, question: 'Why?' }
    expect(surveyInputOf({ ...choice, options: [' Price ', 'Features', ''] }).options).toEqual([
      'Price',
      'Features',
    ])
    expect(surveyInputOf({ kind: 'nps', question: 'Ok?', options: ['A', 'B'] }).options).toEqual([])
    expect(() => surveyInputOf({ ...choice, options: ['Only one'] })).toThrow(SurveyError)
    expect(() => surveyInputOf({ ...choice, options: ['Same', 'same'] })).toThrow(SurveyError)
    expect(() => surveyInputOf({ ...choice, options: 'abcdefg'.split('') })).toThrow(SurveyError)
    expect(() => surveyInputOf({ ...choice, options: ['A', 'x'.repeat(81)] })).toThrow(SurveyError)
  })

  it('takes a page as a path, with * for any part', () => {
    const nps = { kind: 'nps' as const, question: 'Ok?' }
    expect(surveyInputOf({ ...nps, page: ' /pricing* ' }).page).toBe('/pricing*')
    expect(surveyInputOf({ ...nps, page: '' }).page).toBeNull()
    expect(surveyInputOf({ ...nps, page: '/' }).page).toBe('/')
    for (const page of ['pricing', '/a b', '/*', `/${'x'.repeat(200)}`]) {
      expect(() => surveyInputOf({ ...nps, page })).toThrow(SurveyError)
    }
    expect(surveyPageMatches('/pricing*', '/pricing')).toBe(true)
    expect(surveyPageMatches('/pricing*', '/pricing/team')).toBe(true)
    expect(surveyPageMatches('/blog/*/edit', '/blog/a/b/edit')).toBe(true)
    expect(surveyPageMatches('/pricing', '/pricing/team')).toBe(false)
    expect(surveyPageMatches('/a.b', '/axb')).toBe(false)
    expect(surveyPageMatches(null, '/anything')).toBe(true)
  })

  it('refuses what makes no sense', () => {
    expect(() => surveyInputOf({ kind: 'nps', question: ' ' })).toThrow(SurveyError)
    expect(() => surveyInputOf({ kind: 'nps', question: 'x'.repeat(201) })).toThrow(SurveyError)
    expect(() => surveyInputOf({ kind: 'csat', question: 'Ok?', afterDays: 400 })).toThrow(
      SurveyError,
    )
    expect(() => surveyInputOf({ kind: 'poll' as never, question: 'Ok?' })).toThrow(SurveyError)
  })
})

describe('npsOf and csatOf', () => {
  it('counts promoters minus detractors, and leaves out scores off the scale', () => {
    expect(npsOf({ 10: 5, 9: 1, 8: 2, 6: 1, 0: 1, 11: 50 })).toEqual({ answers: 10, nps: 40 })
    expect(npsOf({})).toEqual({ answers: 0, nps: null })
  })

  it('averages satisfaction and the share of 4 and 5', () => {
    expect(csatOf({ 5: 2, 4: 1, 2: 1, 0: 9 })).toEqual({ answers: 4, average: 4, satisfied: 75 })
    expect(csatOf({})).toEqual({ answers: 0, average: null, satisfied: null })
  })
})
