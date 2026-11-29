import { describe, expect, it } from 'vitest'
import { type ClientHints, inferClient, normalizeClient, withClient } from './client'

const none: ClientHints = { lib: '', os: '', origin: '', fromBrowser: false, platform: '' }

describe('normalizeClient', () => {
  it('keeps one shape and folds the usual other names', () => {
    expect(normalizeClient('iOS')).toBe('ios')
    expect(normalizeClient(' Web ')).toBe('web')
    expect(normalizeClient('Browser')).toBe('web')
    expect(normalizeClient('iPhone')).toBe('ios')
    expect(normalizeClient('Chrome Extension')).toBe('extension')
    expect(normalizeClient('server')).toBe('api')
    expect(normalizeClient('Smart_TV')).toBe('smart-tv')
    expect(normalizeClient('mcp')).toBe('mcp')
  })

  it('is empty for what is not a name', () => {
    expect(normalizeClient(undefined)).toBe('')
    expect(normalizeClient(42)).toBe('')
    expect(normalizeClient('  ')).toBe('')
    expect(normalizeClient('!!!')).toBe('')
    expect(normalizeClient('x'.repeat(50))).toHaveLength(32)
  })
})

describe('inferClient', () => {
  it('reads the PostHog library first', () => {
    expect(inferClient({ ...none, lib: 'web' })).toBe('web')
    expect(inferClient({ ...none, lib: 'posthog-ios' })).toBe('ios')
    expect(inferClient({ ...none, lib: 'posthog-react-native', os: 'Android' })).toBe('android')
    expect(inferClient({ ...none, lib: 'posthog-node', fromBrowser: true })).toBe('api')
  })

  it('tells an extension and a browser apart', () => {
    expect(inferClient({ ...none, origin: 'chrome-extension://abc', fromBrowser: true })).toBe(
      'extension',
    )
    expect(inferClient({ ...none, origin: 'https://pagebird.com', fromBrowser: true })).toBe('web')
  })

  it('goes by the source when the request does not say', () => {
    expect(inferClient({ ...none, platform: 'node' })).toBe('api')
    expect(inferClient({ ...none, platform: 'mobile', os: 'iOS' })).toBe('ios')
    expect(inferClient({ ...none, platform: 'mobile' })).toBeNull()
    expect(inferClient({ ...none, platform: 'nextjs' })).toBeNull()
  })
})

describe('withClient', () => {
  it('keeps what the app sent, in one shape', () => {
    expect(withClient({ client: 'web', plan: 'pro' }, { ...none, platform: 'node' })).toEqual({
      client: 'web',
      plan: 'pro',
    })
    expect(withClient({ client: 'iOS' }, none)).toEqual({ client: 'ios' })
    expect(withClient({ client: 'iPhone' }, none)).toEqual({
      client: 'ios',
      $client_sent: 'iPhone',
    })
  })

  it('infers and marks a missing one', () => {
    expect(withClient({}, { ...none, platform: 'python' })).toEqual({
      client: 'api',
      $client_inferred: true,
    })
    expect(withClient({ client: '' }, none)).toEqual({})
  })

  it('never loses a value it cannot use', () => {
    expect(withClient({ client: 7 }, { ...none, platform: 'node' })).toEqual({
      client: 'api',
      $client_inferred: true,
      $client_sent: 7,
    })
  })
})
