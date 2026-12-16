import { describe, expect, it } from 'vitest'
import { chartInputOf, checkChart } from './chart-rules'

describe('saved chart rules', () => {
  it('reads a form, keeping only what fits the source', () => {
    const input = chartInputOf({
      name: ' Purchases ',
      source: 'event',
      subject: 'purchase',
      measure: 'sum',
      property: 'amount',
      filters: [
        { property: 'plan', op: 'is', value: 'pro' },
        { property: ' ', op: 'is' },
      ],
      by: '',
      display: 'bar',
      period: '30d',
      onOverview: 'on',
    })
    expect(input).toMatchObject({
      name: 'Purchases',
      measure: 'sum',
      property: 'amount',
      by: null,
      display: 'bar',
      period: '30d',
      onOverview: true,
      onTv: false,
    })
    expect(input.filters).toHaveLength(1)
    expect(checkChart(input)).toBeNull()
  })

  it('falls back to a measure the source has, and refuses what cannot be drawn', () => {
    expect(chartInputOf({ source: 'metric', measure: 'people' }).measure).toBe('avg')
    expect(chartInputOf({ source: 'event', measure: 'rate' }).measure).toBe('count')
    expect(chartInputOf({ display: 'pie', period: '1y' })).toMatchObject({
      display: 'line',
      period: '7d',
    })
    const base = chartInputOf({ name: 'x', subject: 'purchase' })
    expect(checkChart({ ...base, name: '' })).toBe('name')
    expect(checkChart({ ...base, subject: '' })).toBe('subject')
    expect(checkChart({ ...base, measure: 'sum', property: null })).toBe('property')
    expect(checkChart({ ...base, source: 'metric', measure: 'people' })).toBe('measure')
    expect(
      checkChart({ ...base, filters: [{ property: 'amount', op: 'gt', value: 'lots' }] }),
    ).toBe('filter')
  })
})
