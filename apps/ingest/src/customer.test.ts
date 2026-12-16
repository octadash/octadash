import { describe, expect, it } from 'vitest'
import { accountFromGroups, accountOf, withAccount } from './customer'
import { exceptionAsSentryEvent } from './posthog'

describe('accounts from PostHog groups', () => {
  it('takes the first known group type, else the only group', () => {
    expect(accountFromGroups({ project: 'p1', company: 'acme' })).toBe('acme')
    expect(accountFromGroups({ Workspace: 'w1', team: 't1' })).toBe('w1')
    expect(accountFromGroups({ project: 'p1' })).toBe('p1')
    expect(accountFromGroups({ project: 'p1', instance: 'i1' })).toBeUndefined()
    expect(accountFromGroups({ company: 42 })).toBe('42')
    expect(accountFromGroups({ company: '  ' })).toBeUndefined()
    expect(accountFromGroups(['acme'])).toBeUndefined()
    expect(accountFromGroups(undefined)).toBeUndefined()
  })

  it('keeps the $customer the app sent and fills it in from $groups otherwise', () => {
    expect(withAccount({ $customer: 'cus_1', $groups: { company: 'acme' } }).$customer).toBe(
      'cus_1',
    )
    expect(withAccount({ $groups: { company: 'acme' }, plan: 'pro' })).toEqual({
      $groups: { company: 'acme' },
      plan: 'pro',
      $customer: 'acme',
    })
    const plain = { plan: 'pro' }
    expect(withAccount(plain)).toBe(plain)
    expect(accountOf({ $customer: 'cus_1' })).toBe('cus_1')
  })

  it('tags a PostHog exception with its account, never an e-mail', () => {
    const entry = (properties: Record<string, unknown>) => ({
      name: '$exception',
      item: { event: '$exception', properties: { $exception_type: 'TypeError', ...properties } },
      at: new Date('2026-12-16T10:00:00Z'),
      bytes: 10,
    })
    expect(exceptionAsSentryEvent(entry({ $groups: { company: 'acme' } })).tags).toEqual({
      customer: 'acme',
    })
    expect(exceptionAsSentryEvent(entry({ $customer: 'ana@example.com' })).tags).toBeUndefined()
    expect(exceptionAsSentryEvent(entry({})).tags).toBeUndefined()
  })
})
