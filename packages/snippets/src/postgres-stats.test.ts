import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { postgresStatsSnippet } from './postgres-stats'

describe('postgresStatsSnippet', () => {
  const o = { ingestUrl: 'https://ingest.example.com/', publicKey: 'opk_test' }

  it('sends the metrics and the slow queries with the key, the password left to the collector', () => {
    const compose = parse(postgresStatsSnippet('compose', o).code)
    const service = compose.services['postgres-stats']
    expect(service.environment.POSTGRES_ADDRESS).toBe('postgres:5432')
    const config = parse(service.environment.OCTADASH_COLLECTOR_CONFIG)
    // `$$` in the compose file reaches the collector as `$`.
    expect(config.receivers.postgresql.password).toBe('$${env:POSTGRES_PASSWORD}')
    expect(config.receivers.postgresql.events['db.server.top_query']).toEqual({ enabled: true })
    expect(config.exporters['otlp_http/octadash'].endpoint).toBe('https://ingest.example.com/otlp')
    expect(config.service.pipelines['logs/postgres'].receivers).toEqual(['postgresql'])
    expect(config.service.pipelines['metrics/postgres'].receivers).toEqual(['postgresql'])
  })

  it('reads the variables as they are in a collector file', () => {
    const config = parse(postgresStatsSnippet('collector', o).code)
    expect(config.receivers.postgresql.endpoint).toBe(['$', '{env:POSTGRES_ADDRESS}'].join(''))
  })
})
