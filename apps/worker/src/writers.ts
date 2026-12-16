import type { Logger } from '@octadash/core'
import {
  AREA_RETENTION,
  areaOfReceived,
  BROWSER_LOG_SCOPE,
  type ClickHouseClient,
  type EventRow,
  insertAiCalls,
  insertAiRatings,
  insertEvents,
  insertMetrics,
  insertPersonUpdates,
  insertReceived,
  insertSpans,
  insertUsageCosts,
  type PersonUpdateRow,
  type QueuedError,
  type QueuedLog,
  type QueuedMetric,
  type QueuedReceived,
  type QueuedSpan,
  type UploadJob,
} from '@octadash/db'
import { type Redis, type ServicesHeardStore, servicesOf, startConsumer } from '@octadash/queue'
import {
  aiCallsFromEvents,
  aiCallsFromSpans,
  aiRatingsFromEvents,
  aiRatingsFromLogs,
  aiRatingsFromSpans,
} from './ai'
import { type ErrorWriterDeps, writeErrors } from './errors'
import { createLogWriter, type LogWriterDeps } from './logs'
import { cachedRetention } from './retention'
import type { EventRouter } from './routing'
import { runUpload, type UploadDeps } from './source-maps'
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
  /** Source map uploads and release calls; left out without file storage. */
  uploads?: UploadDeps,
  /** When each service last sent: the "service went quiet" check reads it. */
  heard?: ServicesHeardStore,
  /** When each product last sent an event: the "products stopped together" check reads it. */
  eventsHeard?: ServicesHeardStore,
) {
  // A failed write here only delays that check by a minute; the data is kept.
  // Console lines of the browser script come when people hit a problem, not at a pace.
  const markHeard = (
    rows: readonly { org_id: string; project_id: string; service: string; scope?: string }[],
  ) =>
    heard
      ?.mark(servicesOf(rows.filter((row) => row.scope !== BROWSER_LOG_SCOPE)), new Date())
      .catch((err) => log.warn({ err }, 'could not mark services heard'))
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
        await insertAiRatings(clickhouse, aiRatingsFromEvents(kept), token)
        // `$cost` events feed usage cost the same way.
        await insertUsageCosts(clickhouse, usageCostsFromEvents(kept), token)
        await eventsHeard
          ?.mark(servicesOf(kept.map((row) => ({ ...row, service: 'events' }))), new Date())
          .catch((err) => log.warn({ err }, 'could not mark events heard'))
        log.debug({ rows: kept.length, discarded: rows.length - kept.length }, 'events written')
      },
      { log },
    ),
    startConsumer(
      valkey,
      'people',
      async (rows, token) => {
        // Profiles follow the product's usage retention, like its events.
        const people = rows as PersonUpdateRow[]
        const days = await eventRetention(people.map((row) => row.project_id))
        await insertPersonUpdates(
          clickhouse,
          people.map((row) => ({
            ...row,
            retention_days: days.get(row.project_id) ?? AREA_RETENTION.events.defaultDays,
          })),
          token,
        )
        log.debug({ rows: people.length }, 'person updates written')
      },
      { log },
    ),
    startConsumer(
      valkey,
      'errors',
      (rows, token) => writeErrors(rows as QueuedError[], token, errorDeps),
      { log },
    ),
    startConsumer(
      valkey,
      'logs',
      async (rows, token) => {
        await writeLogs(rows as QueuedLog[], token)
        await insertAiRatings(clickhouse, aiRatingsFromLogs(rows as QueuedLog[]), token)
        await markHeard(rows as QueuedLog[])
      },
      { log },
    ),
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
        await insertAiRatings(clickhouse, aiRatingsFromSpans(rows as QueuedSpan[]), token)
        await markHeard(rows as QueuedSpan[])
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
        await markHeard(rows as QueuedMetric[])
        log.debug({ rows: rows.length }, 'metrics written')
      },
      { log },
    ),
  ]
  if (uploads) {
    consumers.push(
      startConsumer(
        valkey,
        'uploads',
        async (jobs) => {
          for (const job of jobs as UploadJob[]) {
            try {
              await runUpload(job, uploads)
            } catch (err) {
              // Retried with backoff; a job that still fails after half an hour stops holding the others.
              if (Date.now() - job.at < 30 * 60_000) throw err
              log.error({ err, org: job.orgId, type: job.type }, 'upload given up')
            }
          }
        },
        // One bundle at a time: each may be hundreds of megabytes.
        { log, count: 1 },
      ),
    )
  }
  return {
    async stop() {
      await Promise.all(consumers.map((consumer) => consumer.stop()))
    },
  }
}
