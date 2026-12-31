import { describe, expect, it } from 'vitest'
import {
  histogramStep,
  levelTag,
  logsHref,
  parseLogsState,
  plainLogText,
  queryValue,
  readableBytes,
  searchablePhrase,
  withTerm,
} from './logs'
import { LOG_TABS, logSnippet, logTabOf } from './logs-setup'

describe('logs state', () => {
  it('reads the address with defaults', () => {
    expect(parseLogsState({})).toEqual({
      period: { id: '24h' },
      q: '',
      live: true,
      source: null,
      health: false,
      patterns: false,
    })
    expect(parseLogsState({ period: '7d', q: ' level:error ', live: '0' })).toEqual({
      period: { id: '7d', chosen: true },
      q: 'level:error',
      live: false,
      source: null,
      health: false,
      patterns: false,
    })
    expect(parseLogsState({ health: '1' }).health).toBe(true)
    expect(parseLogsState({ period: 'year' }).period).toEqual({ id: '24h' })
  })

  it('leaves defaults out of links', () => {
    const state = parseLogsState({})
    expect(logsHref('/all/logs', state, {})).toBe('/all/logs')
    expect(logsHref('/all/logs', state, { q: 'service:api', period: { id: '7d' } })).toBe(
      '/all/logs?period=7d&q=service%3Aapi',
    )
    expect(logsHref('/all/logs', state, { health: true })).toBe('/all/logs?health=1')
    expect(parseLogsState({ view: 'patterns' }).patterns).toBe(true)
    expect(logsHref('/all/logs', state, { patterns: true })).toBe('/all/logs?view=patterns')
  })

  it('adds a term to the search once', () => {
    expect(withTerm('', '-pattern:abc')).toBe('-pattern:abc')
    expect(withTerm(' level:error  "time out" ', '-pattern:abc')).toBe(
      'level:error "time out" -pattern:abc',
    )
    expect(withTerm('-pattern:abc', '-pattern:abc')).toBe('-pattern:abc')
  })

  it('reads a line without terminal colors', () => {
    const esc = String.fromCharCode(27)
    expect(plainLogText(`--> GET /health ${esc}[32m200${esc}[0m 1ms`)).toBe(
      '--> GET /health 200 1ms',
    )
    expect(plainLogText('--> GET /health [32m200[0m 1ms')).toBe('--> GET /health 200 1ms')
    const warn =
      '[2m2026-11-28T22:25:05.410Z[0m [33mWARN[0m [1m[Better Auth]: [0m Base URL is not set. Set the baseURL option.'
    expect(plainLogText(warn)).toBe(
      '2026-11-28T22:25:05.410Z WARN [Better Auth]:  Base URL is not set. Set the baseURL option.',
    )
    // The phrase a search looks for is a stretch the stored line has as it is.
    expect(searchablePhrase(warn)).toBe('Base URL is not set. Set the baseURL option.')
    expect(searchablePhrase('Out of memory "heap"')).toBe('Out of memory')
    expect(plainLogText(`${esc}[1;31mfailed${esc}[39;49m`)).toBe('failed')
    expect(plainLogText('items [3] of [10]')).toBe('items [3] of [10]')
  })

  it('keeps about 90 bars or fewer', () => {
    expect(histogramStep(86_400_000)).toBe(900)
    expect(histogramStep(3_600_000)).toBe(300)
    expect((30 * 86_400) / histogramStep(30 * 86_400_000)).toBe(90)
    expect((90 * 86_400) / histogramStep(90 * 86_400_000)).toBe(90)
  })

  it('formats levels, values and bytes', () => {
    expect(levelTag('fatal')).toBe('FTL')
    expect(levelTag('whatever')).toBe('INF')
    expect(queryValue('api')).toBe('api')
    expect(queryValue('POST /orders')).toBe('"POST /orders"')
    expect(readableBytes(1_200_000_000, 'en')).toBe('1.2 GB')
    expect(readableBytes(512, 'en')).toBe('512 byte')
  })
})

describe('logs setup', () => {
  const options = {
    ingestUrl: 'https://ingest.example.com',
    publicKey: 'pk123',
    service: 'api',
  }

  it('picks a tab from the platform', () => {
    expect(logTabOf('dotnet')).toBe('dotnet')
    expect(logTabOf('nextjs')).toBe('node')
    expect(logTabOf('other')).toBe('other')
    expect(logTabOf(null)).toBe('dotnet')
  })

  it('every snippet carries the key, the service and the address', () => {
    for (const tab of LOG_TABS) {
      const s = logSnippet(tab, options)
      expect(s.code, tab).toContain('pk123')
      // The Collector receives service.name from the apps that send to it.
      if (tab !== 'collector') expect(s.code, tab).toContain('api')
      expect(s.code, tab).toContain('https://ingest.example.com/otlp')
    }
  })
})
