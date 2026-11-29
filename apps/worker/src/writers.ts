import type { Logger } from '@octadash/core'
import {
  AREA_RETENTION,
  areaOfReceived,
  type ClickHouseClient,
  type EventRow,
  insertAiCalls,
  insertEvents,
  insertMetrics,
  insertReceived,
  insertSpans,
  insertUsageCosts,
  type QueuedError,
  type QueuedLog,
  type QueuedMetric,
  type QueuedReceived,
  type QueuedSpan,
} from '@octadash/db'
import { type Redis, startConsumer } from '@octadash/queue'
import { aiCallsFromEvents, aiCallsFromSpans } from './ai'
import { type ErrorWriterDeps, writeErrors } from './errors'
import { createLogWriter, type LogWriterDeps } from './logs'
import { cachedRetention } from './retention'
import type { EventRouter } from './routing'
import { usageCostsFromEvents } from './usage-costs'

/**
 * Moves what the ingest queued into ClickHouse: one consumer per stream. More
 * workers can run side by side; the consumer group splits the entries.
 */
export function startWriters(
  valkey: Redis,
  clickhouse: ClickHouseClient,
  router: EventRouter,
  errors: Omit<ErrorWriterDeps, 'router' | 'log' | 'retentionOf'> & {
    loadRetention(projectIds: string[]): Promise<Map<string, number>>
  },
  logs: Omit<LogWriterDeps, 'router' | 'log'>,
  events: { loadRetention(projectIds: string[]): Promise<Map<string, number>> },
  log: Logger,
  retention: { receivedDays: number; traceDays: number; metricDays: number },
) {
  const writeLogs = createLogWriter({ ...logs, router, log })
  const errorDeps: ErrorWriterDeps = {
    ...errors,
    retentionOf: cachedRetention(errors.loadRetention, AREA_RETENTION.errors.defaultDays),
    router,
    log,
  }
  const eventRetention = cachedRetention(events.loadRetention, AREA_RETENTION.events.defaultDays)
  const consumers = [
    startConsumer(
      valkey,
      'events',
      async (rows, token) => {
        // A batch retried after a failed insert counts its discarded events again;
        // the count is a hint on the card, not billing.
        const kept = await router.route(rows as EventRow[])
        const days = await eventRetention(kept.map((row) => row.project_id))
        await insertEvents(
          clickhouse,
          kept.map((row) => ({
            ...row,
            retention_days: days.get(row.project_id) ?? AREA_RETENTION.events.defaultDays,
          })),
          token,
        )
        // PostHog's AI events also feed AI cost; the event itself stays in `events`.
        await insertAiCalls(clickhouse, aiCallsFromEvents(kept), token)
        // `$cost` events feed usage cost the same way.
        await insertUsageCosts(clickhouse, usageCostsFromEvents(kept), token)
        log.debug({ rows: kept.length, discarded: rows.length - kept.length }, 'events written')
      },
      { log },
    ),
    startConsumer(
      valkey,
      'errors',
      (rows, token) => writeErrors(rows as QueuedError[], token, errorDeps),
      { log },
    ),
    startConsumer(valkey, 'logs', (rows, token) => writeLogs(rows as QueuedLog[], token), { log }),
    startConsumer(
      valkey,
      'received',
      async (rows, token) => {
        const kept = await router.route(rows as QueuedReceived[], (row) => areaOfReceived(row.kind))
        await insertReceived(
          clickhouse,
          kept.map((row) => ({ ...row, retention_days: retention.receivedDays })),
          token,
        )
        log.debug({ rows: kept.length, discarded: rows.length - kept.length }, 'received written')
      },
      { log },
    ),
    startConsumer(
      valkey,
      'spans',
      async (rows, token) => {
        // Spans belong to no area yet, so no product can have turned them off.
        await insertSpans(
          clickhouse,
          (rows as QueuedSpan[]).map((row) => ({ ...row, retention_days: retention.traceDays })),
          token,
        )
        // Model calls (`gen_ai` spans) also feed AI cost, kept longer than the spans.
        await insertAiCalls(clickhouse, aiCallsFromSpans(rows as QueuedSpan[]), token)
        log.debug({ rows: rows.length }, 'spans written')
      },
      { log },
    ),
    startConsumer(
      valkey,
      'metrics',
      async (rows, token) => {
        // Metrics belong to no area yet, so no product can have turned them off.
        await insertMetrics(
          clickhouse,
          (rows as QueuedMetric[]).map((row) => ({ ...row, retention_days: retention.metricDays })),
          token,
        )
        log.debug({ rows: rows.length }, 'metrics written')
      },
      { log },
    ),
  ]
  return {
    async stop() {
      await Promise.all(consumers.map((consumer) => consumer.stop()))
    },
  }
}
