import { COLLECTOR_IMAGE } from './server-stats'

/**
 * A Postgres database watched by the OpenTelemetry Collector's PostgreSQL
 * receiver: size, connections against the limit and deadlocks as metrics, and
 * the slowest queries (from `pg_stat_statements`) as `db.server.top_query`
 * events, kept with the logs. Uptime's Databases table reads them. The panel
 * and the docs show the same code.
 */

export const POSTGRES_STATS_WAYS = ['compose', 'collector'] as const
export type PostgresStatsWay = (typeof POSTGRES_STATS_WAYS)[number]

/** What the Databases table reads. */
export const POSTGRES_METRICS = {
  size: 'postgresql.db_size',
  backends: 'postgresql.backends',
  maxConnections: 'postgresql.connection.max',
  deadlocks: 'postgresql.deadlocks',
} as const

/** The resource attribute that names the database server: the address the collector reads it at. */
export const POSTGRES_SERVER_ATTRIBUTE = 'postgresql.server'

/** The event each slow query arrives as, one per query and interval. */
export const POSTGRES_TOP_QUERY_EVENT = 'db.server.top_query'

function config(base: string, key: string, indent: string, inCompose: boolean) {
  // Inside a compose file `$` starts compose's own variables: `$$` reaches the collector.
  const env = (name: string) => `${inCompose ? '$$' : '$'}{env:${name}}`
  return `receivers:
  postgresql:
    endpoint: ${env('POSTGRES_ADDRESS')}
    username: ${env('POSTGRES_USER')}
    password: ${env('POSTGRES_PASSWORD')}
    collection_interval: 60s
    tls:
      insecure: true
    metrics:
      postgresql.deadlocks:
        enabled: true
    events:
      db.server.top_query:
        enabled: true
    top_query_collection:
      max_rows_per_query: 1000
      top_n_query: 20
processors:
  resource_detection:
    detectors: [system]
    system:
      hostname_sources: ["os"]
  # Names the database server by its address, whatever host the collector runs on.
  resource/postgres:
    attributes:
      - key: postgresql.server
        value: ${env('POSTGRES_ADDRESS')}
        action: upsert
exporters:
  otlp_http/octadash:
    endpoint: ${base}
    headers:
      x-octadash-key: ${key}
service:
  pipelines:
    metrics/postgres:
      receivers: [postgresql]
      processors: [resource_detection, resource/postgres]
      exporters: [otlp_http/octadash]
    logs/postgres:
      receivers: [postgresql]
      processors: [resource_detection, resource/postgres]
      exporters: [otlp_http/octadash]`
    .split('\n')
    .map((line) => (line ? indent + line : line))
    .join('\n')
}

/**
 * compose: a small collector of its own next to the database, reaching it by
 * the address in POSTGRES_ADDRESS (on Coolify, the database's internal host
 * and port, with the collector on the same network). collector: what to add to
 * a collector already running, with the same three variables set.
 */
export function postgresStatsSnippet(
  way: PostgresStatsWay,
  o: { ingestUrl: string; publicKey: string },
) {
  const base = `${o.ingestUrl.replace(/\/+$/, '')}/otlp`
  if (way === 'collector') {
    return { file: 'otel-collector.yaml', code: config(base, o.publicKey, '', false) }
  }
  return {
    file: 'docker-compose.yml',
    code: `services:
  postgres-stats:
    image: ${COLLECTOR_IMAGE}
    command: ["--config=env:OCTADASH_COLLECTOR_CONFIG"]
    restart: unless-stopped
    environment:
      # Where the collector reaches the database, and a user that can read its statistics.
      POSTGRES_ADDRESS: postgres:5432
      POSTGRES_USER: octadash_reader
      POSTGRES_PASSWORD: change-me
      OCTADASH_COLLECTOR_CONFIG: |
${config(base, o.publicKey, '        ', true)}`,
  }
}

/** Run once in the database: a user that reads statistics only, and the slow query view. */
export const POSTGRES_READER_SQL = `CREATE USER octadash_reader WITH PASSWORD 'change-me';
GRANT pg_monitor TO octadash_reader;
-- Slow queries need pg_stat_statements: add it to shared_preload_libraries, restart, then:
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`
