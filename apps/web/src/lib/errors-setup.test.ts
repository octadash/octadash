import { describe, expect, it } from 'vitest'
import { areaSetup } from './area-setup'
import {
  ERROR_PLATFORMS,
  errorPlatformOf,
  errorRuntimeOf,
  errorSnippet,
  errorsSetup,
  isErrorPlatform,
  testError,
} from './errors-setup'

const options = {
  ingestUrl: 'https://in.example/',
  publicKey: 'k'.repeat(32),
  dsn: `https://${'k'.repeat(32)}@in.example/4`,
}

describe('Set up Errors', () => {
  it('puts the DSN in every Sentry SDK snippet and the key in the script and the Node SDK', () => {
    for (const platform of ERROR_PLATFORMS) {
      const snippet = errorSnippet(platform, options)
      if (platform === 'html') {
        expect(snippet.code).toMatch(/src="https:\/\/in\.example\/[a-z][a-z0-9]{5}\/l\.js"/)
        expect(snippet.code).toContain(`data-key="${options.publicKey}"`)
      } else if (platform === 'react-native') {
        expect(snippet.install).toContain('@octadash/react-native')
        expect(snippet.code).toContain(`key: '${options.publicKey}'`)
        expect(snippet.code).toContain(`host: 'https://in.example'`)
      } else if (platform === 'node') {
        expect(snippet.install).toBe('npm install @octadash/node')
        expect(snippet.code).toContain(`key: '${options.publicKey}'`)
        expect(snippet.code).toContain(`host: 'https://in.example'`)
      } else {
        expect(snippet.code).toContain(options.dsn)
      }
    }
    expect(errorSnippet('python', options).code).toMatch(/^import os\nimport sentry_sdk/)
  })

  it('knows its platforms and sends a test error the ingest reads', () => {
    expect(isErrorPlatform('dotnet')).toBe(true)
    expect(isErrorPlatform('wordpress')).toBe(false)
    // A mobile source opens Set up on the app SDKs, with the Sentry SDK beside ours.
    expect(errorPlatformOf('mobile')).toBe('react-native')
    expect(errorPlatformOf('wordpress')).toBe('other')
    expect(errorRuntimeOf('react-native-sentry')).toBe('app')
    expect(errorSnippet('react-native-sentry', options).install).toContain('@sentry/react-native')
    const body = testError('abc', new Date(1_795_000_000_000))
    expect(body.key).toBe('abc')
    expect(body.events[0]?.exception.values[0]?.type).toBe('OctadashTestError')
  })
})

describe('where a product stands on Errors', () => {
  const site = { id: 's1', name: 'Site', platform: 'html', areas: ['traffic'] }
  const api = { id: 's2', name: 'API', platform: 'node', areas: ['logs'] }
  const sdk = { id: 's3', name: 'App', platform: 'nextjs', areas: ['errors'] }
  const base = { sources: [], hadIssue: false, dismissed: false }

  it('sends once an issue was ever seen, even if the source is gone', () => {
    expect(errorsSetup({ ...base, hadIssue: true })).toEqual({ state: 'sending', source: null })
    expect(errorsSetup({ ...base, sources: [api, sdk], hadIssue: true }).source).toBe(sdk)
  })

  it('waits on the source set for Errors, unless the product won’t use Errors', () => {
    expect(errorsSetup({ ...base, sources: [site, sdk] })).toEqual({
      state: 'waiting',
      source: sdk,
    })
    // A page script would send errors anyway; "I won't use this" still wins.
    expect(errorsSetup({ ...base, sources: [site, sdk], dismissed: true }).state).toBe('dismissed')
  })

  it('starts from the page script first, then any source', () => {
    expect(errorsSetup({ ...base, sources: [api, site] }).source).toBe(site)
    expect(errorsSetup({ ...base, sources: [api] })).toEqual({
      state: 'canUse',
      source: api,
      candidates: [api],
    })
  })

  it('tells nothing yet from a product that won’t use Errors', () => {
    expect(errorsSetup(base).state).toBe('none')
    expect(errorsSetup({ ...base, sources: [site], dismissed: true }).state).toBe('dismissed')
  })
})

describe('where a product stands on Logs and Traffic', () => {
  const site = { id: 's1', name: 'Site', platform: 'html', areas: ['traffic', 'errors'] }
  const api = { id: 's2', name: 'API', platform: 'node', areas: ['errors'] }
  const base = { hadData: false, dismissed: false }

  it('never offers a page script for logs, nor a server for page views', () => {
    expect(areaSetup('logs', { ...base, sources: [site] }).state).toBe('none')
    expect(areaSetup('logs', { ...base, sources: [site, api] }).source).toBe(api)
    expect(areaSetup('usage', { ...base, sources: [api, site] }).source).toBe(site)
    expect(areaSetup('usage', { ...base, sources: [api, site] }).candidates).toEqual([site, api])
    expect(areaSetup('traffic', { ...base, sources: [api] }).state).toBe('none')
  })
})
