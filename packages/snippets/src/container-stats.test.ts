import { describe, expect, it } from 'vitest'
import { containerStatsSnippet } from './container-stats'

describe('containerStatsSnippet', () => {
  it('sends Docker stats to the ingest with the key', () => {
    const o = { ingestUrl: 'https://ingest.example.com/', publicKey: 'opk_test' }
    const compose = containerStatsSnippet('compose', o).code
    expect(compose).toContain('/var/run/docker.sock:/var/run/docker.sock:ro')
    expect(compose).toContain('        endpoint: https://ingest.example.com/otlp')
    expect(compose).toContain('          x-octadash-key: opk_test')
    const collector = containerStatsSnippet('collector', o).code
    expect(collector.startsWith('receivers:\n  docker_stats:')).toBe(true)
    expect(collector).toContain('receivers: [docker_stats]')
  })
})
