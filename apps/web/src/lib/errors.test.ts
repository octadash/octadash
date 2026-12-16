import { describe, expect, it } from 'vitest'
import {
  breadcrumbText,
  errorsHref,
  issueTitle,
  parseErrorsState,
  personLabel,
  sortIssues,
} from './errors'

describe('errors list state', () => {
  it('reads the address and keeps defaults out of links', () => {
    const state = parseErrorsState({ tab: 'mine', sort: 'nope', show: '100' })
    expect(state).toEqual({
      period: { id: '24h' },
      tab: 'mine',
      sort: 'people',
      metric: 'events',
      show: 100,
      source: null,
      release: null,
    })
    expect(errorsHref('/all/errors', state, { tab: 'unresolved', show: 50 })).toBe('/all/errors')
    expect(errorsHref('/all/errors', state, { period: { id: '7d' } })).toBe(
      '/all/errors?period=7d&tab=mine&show=100',
    )
    expect(parseErrorsState({ show: '-3' }).show).toBe(50)
    const one = parseErrorsState({ source: '0b6f3c1e-9a2d-4c7b-8e5f-1d2a3b4c5d6e' })
    expect(one.source).toBe('0b6f3c1e-9a2d-4c7b-8e5f-1d2a3b4c5d6e')
    expect(errorsHref('/all/errors', one, {})).toBe(
      '/all/errors?source=0b6f3c1e-9a2d-4c7b-8e5f-1d2a3b4c5d6e',
    )
    expect(errorsHref('/all/errors', one, { source: null })).toBe('/all/errors')
    expect(parseErrorsState({ source: "x' OR 1=1" }).source).toBeNull()
  })

  it('keeps one release in the address', () => {
    const state = parseErrorsState({ release: ' 1.4.0 ' })
    expect(state.release).toBe('1.4.0')
    expect(parseErrorsState({ release: '' }).release).toBeNull()
    expect(errorsHref('/all/errors', state, {})).toBe('/all/errors?release=1.4.0')
    expect(errorsHref('/all/errors', state, { release: null })).toBe('/all/errors')
  })

  it('writes breadcrumbs in one line', () => {
    expect(
      breadcrumbText({
        message: '',
        data: { from: 'https://a.test/', to: 'https://a.test/cart?x=1' },
      }),
    ).toBe('/ → /cart?x=1')
    expect(breadcrumbText({ message: 'POST https://a.test/api', data: { status_code: 500 } })).toBe(
      'POST https://a.test/api · 500',
    )
    expect(
      breadcrumbText({ message: '', data: { method: 'GET', url: '/api', status_code: 404 } }),
    ).toBe('GET /api · 404')
    expect(breadcrumbText({ message: 'clicked' })).toBe('clicked')
    expect(breadcrumbText({ message: '', data: { a: 1 } })).toBe('{"a":1}')
  })

  it('sorts by paying customers, then people', () => {
    const at = new Date()
    const issues = [
      { id: 'a', events: 9, people: 9, paying: 0, first_seen: at, last_seen: at },
      { id: 'b', events: 1, people: 1, paying: 2, first_seen: at, last_seen: at },
    ]
    expect(sortIssues(issues, 'paying').map((i) => i.id)).toEqual(['b', 'a'])
  })

  it('sorts by people, then events', () => {
    const at = new Date(0)
    const issues = [
      { id: 'a', events: 9, people: 1, first_seen: at, last_seen: at },
      { id: 'b', events: 2, people: 5, first_seen: at, last_seen: at },
      { id: 'c', events: 3, people: 5, first_seen: at, last_seen: at },
    ]
    expect(sortIssues(issues, 'people').map((i) => i.id)).toEqual(['c', 'b', 'a'])
    expect(sortIssues(issues, 'events').map((i) => i.id)).toEqual(['a', 'c', 'b'])
  })

  it('titles issues and names people', () => {
    expect(issueTitle({ type: 'TypeError', value: 'x\nmore' })).toBe('TypeError: x')
    expect(issueTitle({ type: '', value: 'Webhook rejected' })).toBe('Webhook rejected')
    expect(personLabel(`v:${'3f9a'.padEnd(32, '0')}`)).toEqual({ anonymous: true, label: '3f9a' })
    expect(personLabel('u_77')).toEqual({ anonymous: false, label: 'u_77' })
  })
})
