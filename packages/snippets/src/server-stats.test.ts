import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { serverStatsSnippet } from './server-stats'

describe('serverStatsSnippet', () => {
  const o = { ingestUrl: 'https://ingest.example.com/', publicKey: 'opk_test' }

  it('sends the server and its containers to the ingest with the key', () => {
    const compose = parse(serverStatsSnippet('compose', o).code)
    const service = compose.services['server-stats']
    expect(service.network_mode).toBe('host')
    expect(service.volumes).toContain('/:/hostfs:ro')
    const config = parse(service.environment.OCTADASH_COLLECTOR_CONFIG)
    expect(config.receivers.host_metrics.root_path).toBe('/hostfs')
    expect(config.exporters['otlp_http/octadash']).toEqual({
      endpoint: 'https://ingest.example.com/otlp',
      headers: { 'x-octadash-key': 'opk_test' },
    })
    expect(config.service.pipelines.metrics.receivers).toEqual(['docker_stats', 'host_metrics'])
  })

  it('reads the root as it is when the collector runs on the server itself', () => {
    const config = parse(serverStatsSnippet('collector', o).code)
    expect(config.receivers.host_metrics.root_path).toBeUndefined()
    expect(
      config.receivers.host_metrics.scrapers.filesystem.metrics['system.filesystem.utilization'],
    ).toEqual({ enabled: true })
  })
})
