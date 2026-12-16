import { describe, expect, it } from 'vitest'
import { segmentRuleOf } from './segments'

describe('segment rules', () => {
  it('reads what a form or the API sends', () => {
    expect(segmentRuleOf({ kind: 'did', event: ' paid ', days: '30', times: '' })).toEqual({
      kind: 'did',
      event: 'paid',
      days: 30,
      times: 1,
    })
    expect(segmentRuleOf({ kind: 'did_not', event: 'paid', days: 60, times: 5 })).toEqual({
      kind: 'did_not',
      event: 'paid',
      days: 60,
    })
    expect(segmentRuleOf({ kind: 'property', property: 'plan', op: 'set', value: 'x' })).toEqual({
      kind: 'property',
      property: 'plan',
      op: 'set',
      value: '',
    })
  })

  it('refuses what makes no sense', () => {
    expect(segmentRuleOf({ kind: 'did', event: 'paid', days: 0 })).toBeNull()
    expect(segmentRuleOf({ kind: 'did', event: 'paid', days: 181 })).toBeNull()
    expect(segmentRuleOf({ kind: 'did', event: '', days: 7 })).toBeNull()
    expect(segmentRuleOf({ kind: 'property', property: 'plan', op: 'is', value: '' })).toBeNull()
    expect(segmentRuleOf({ kind: 'property', property: 'plan', op: 'like', value: 'x' })).toBeNull()
    expect(segmentRuleOf({ kind: 'sql', event: 'x', days: 1 })).toBeNull()
    expect(segmentRuleOf(null)).toBeNull()
  })
})
