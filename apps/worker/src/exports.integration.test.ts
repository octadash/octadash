import { createLogger, encryptSecret } from '@octadash/core'
import {
  createClickHouse,
  createDb,
  createProject,
  getExportDestination,
  insertUptimeChecks,
  migrateToLatest,
  requestExportBackfill,
  saveExportDestination,
  toClickHouseTime,
} from '@octadash/db'
import type { ExportBatch, ExportSender } from '@octadash/integrations'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clickhouseReader, createExports, destinationConfig } from './exports'

const pgUrl = process.env.DATABASE_URL
const chUrl = process.env.CLICKHOUSE_URL
const SECRET = 'x'.repeat(32)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!pgUrl || !chUrl)(
  'continuous export (needs DATABASE_URL and CLICKHOUSE_URL)',
  () => {
    const { db, pool } = createDb(pgUrl ?? '', { max: 2 })
    const clickhouse = createClickHouse(chUrl ?? 'http://localhost:8123/octadash')
    const org = crypto.randomUUID()
    const monitor = crypto.randomUUID()
    const sent: ExportBatch[] = []
    let failing = false
    const sender: ExportSender = {
      async send(batch) {
        if (failing) throw new Error('The webhook answered 503.')
        sent.push(batch)
      },
      async test() {},
    }
    // Runs happen "later": the rows written by the test are past the settle time.
    const exports = createExports({
      db,
      read: clickhouseReader(clickhouse),
      secret: SECRET,
      log: createLogger('test', 'silent'),
      context: { fetch },
      now: () => new Date(Date.now() + 5 * 60_000),
      senderFor: () => sender,
    })

    beforeAll(() => migrateToLatest(db))
    afterAll(async () => {
      await clickhouse
        .command({ query: `DELETE FROM uptime_checks WHERE org_id = '${org}'` })
        .catch(() => {})
      await clickhouse.close()
      await pool.end()
    })

    const check = (project: string, at: Date, up: 0 | 1 = 1) => ({
      org_id: org,
      project_id: project,
      monitor_id: monitor,
      timestamp: toClickHouseTime(at),
      up,
      status_code: up ? 200 : 503,
      duration_ms: 40,
      error: '',
      cert_days: null,
    })
    const rows = () =>
      sent.flatMap((batch) => batch.body.split('\n').map((line) => JSON.parse(line)))

    it('sends each row written after it was made, once, late rows included', async () => {
      const product = await createProject(db, org, { name: 'Pagebird' })
      const other = await createProject(db, org, { name: 'Lumen' })
      await insertUptimeChecks(clickhouse, [check(product.id, new Date())])
      await sleep(20)
      const id = await saveExportDestination(db, org, {
        name: 'Lake',
        type: 'webhook',
        kinds: ['uptime_checks'],
        projectIds: [product.id],
        format: 'ndjson',
        everyMinutes: 5,
        config: { url: 'https://example.com/in' },
        secrets: { secret: encryptSecret('a-secret-of-sixteen+', SECRET) },
        enabled: true,
      })
      await sleep(20)
      // Two inserts, one of them a check from two days ago that arrives only now.
      await insertUptimeChecks(clickhouse, [
        check(product.id, new Date()),
        check(other.id, new Date()),
      ])
      await sleep(20)
      await insertUptimeChecks(clickhouse, [
        check(product.id, new Date(Date.now() - 2 * 86_400_000), 0),
      ])

      const destination = await getExportDestination(db, org, id)
      if (!destination) throw new Error('no destination')
      expect(destinationConfig(destination, SECRET)).toEqual({
        url: 'https://example.com/in',
        secret: 'a-secret-of-sixteen+',
      })
      await exports.runOne(destination)
      expect(rows()).toHaveLength(2)
      expect(rows().every((row) => row.product === 'pagebird')).toBe(true)
      expect(rows().map((row) => row.up)).toEqual([1, 0])
      expect(rows()[0]).not.toHaveProperty('org_id')

      const after = await getExportDestination(db, org, id)
      expect(after?.rowsSent).toBe(2)
      expect(after?.lastError).toBeNull()
      expect(after?.positions.uptime_checks).toBe(sent.at(-1)?.upto)

      // Nothing new: nothing sent.
      if (!after) throw new Error('no destination')
      await exports.runOne(after)
      expect(rows()).toHaveLength(2)
    })

    it('keeps its position when a delivery fails and sends the same rows next time', async () => {
      const product = await createProject(db, org, { name: 'Orbit' })
      const id = await saveExportDestination(db, org, {
        name: 'Bucket',
        type: 'webhook',
        kinds: ['uptime_checks'],
        projectIds: [product.id],
        format: 'csv',
        everyMinutes: 60,
        config: { url: 'https://example.com/in' },
        secrets: {},
        enabled: true,
      })
      await sleep(20)
      await insertUptimeChecks(clickhouse, [check(product.id, new Date())])
      const before = await getExportDestination(db, org, id)
      if (!before) throw new Error('no destination')

      sent.length = 0
      failing = true
      await exports.runOne(before)
      const failed = await getExportDestination(db, org, id)
      expect(failed?.lastError).toBe('The webhook answered 503.')
      expect(failed?.failingSince).not.toBeNull()
      expect(failed?.positions.uptime_checks).toBe(before.positions.uptime_checks)

      failing = false
      if (!failed) throw new Error('no destination')
      await exports.runOne(failed)
      expect(sent).toHaveLength(1)
      expect(sent[0]?.body.split('\n')[0]).toMatch(/^"product","project_id"/)
      expect(sent[0]?.body.split('\n')[1]).toMatch(/^"orbit"/)
      const fixed = await getExportDestination(db, org, id)
      expect(fixed?.lastError).toBeNull()
      expect(fixed?.failingSince).toBeNull()
      expect(fixed?.rowsSent).toBe(1)
    })

    const signal = (id: string) =>
      db
        .selectFrom('incident')
        .select(['kind', 'level', 'resolved_at', 'project_id', 'data'])
        .where('dedupe_key', '=', `export:${id}:failing`)
        .orderBy('started_at', 'desc')
        .executeTakeFirst()

    it('opens a signal while a destination cannot deliver, and closes it at the next delivery', async () => {
      const product = await createProject(db, org, { name: 'Signal' })
      const id = await saveExportDestination(db, org, {
        name: 'Failing lake',
        type: 'webhook',
        kinds: ['uptime_checks'],
        projectIds: [product.id],
        format: 'ndjson',
        everyMinutes: 5,
        config: { url: 'https://example.com/in' },
        secrets: {},
        enabled: true,
      })
      await sleep(20)
      await insertUptimeChecks(clickhouse, [check(product.id, new Date())])
      const before = await getExportDestination(db, org, id)
      if (!before) throw new Error('no destination')
      failing = true
      await exports.runOne(before)
      const open = await signal(id)
      expect(open?.kind).toBe('export_failing')
      expect(open?.level).toBe('signal')
      expect(open?.resolved_at).toBeNull()
      expect(open?.project_id).toBe(product.id)
      expect(open?.data).toMatchObject({ name: 'Failing lake', error: 'The webhook answered 503.' })

      failing = false
      const failed = await getExportDestination(db, org, id)
      if (!failed) throw new Error('no destination')
      await exports.runOne(failed)
      expect((await signal(id))?.resolved_at).not.toBeNull()
    })

    it('sends the past from a date, only rows written before it began, oldest first, once', async () => {
      const product = await createProject(db, org, { name: 'Archive' })
      const day = 86_400_000
      await insertUptimeChecks(clickhouse, [
        check(product.id, new Date(Date.now() - 10 * day)),
        check(product.id, new Date(Date.now() - 2 * day), 0),
      ])
      await sleep(20)
      await insertUptimeChecks(clickhouse, [check(product.id, new Date(Date.now() - 3 * day))])
      await sleep(20)
      const id = await saveExportDestination(db, org, {
        name: 'Backfilled',
        type: 'webhook',
        kinds: ['uptime_checks'],
        projectIds: [product.id],
        format: 'ndjson',
        everyMinutes: 1440,
        config: { url: 'https://example.com/in' },
        secrets: {},
        enabled: true,
      })
      await sleep(20)
      // Written after it began: the export sends it, the backfill must not.
      await insertUptimeChecks(clickhouse, [check(product.id, new Date(Date.now() - 4 * day))])
      await requestExportBackfill(db, org, id, new Date(Date.now() - 5 * day))

      sent.length = 0
      const destination = await getExportDestination(db, org, id)
      if (!destination) throw new Error('no destination')
      await exports.runOne(destination)
      const past = sent.filter((batch) => batch.backfill)
      const present = sent.filter((batch) => !batch.backfill)
      const times = (batches: ExportBatch[]) =>
        batches.flatMap((b) => b.body.split('\n').map((line) => JSON.parse(line).timestamp))
      expect(times(present)).toHaveLength(1)
      // Three days ago, then two: ten days ago is before the date asked.
      expect(past.flatMap((b) => b.body.split('\n').map((l) => JSON.parse(l).up))).toEqual([1, 0])
      expect(times(past).toSorted()).toEqual(times(past))

      const after = await getExportDestination(db, org, id)
      expect(after?.backfill?.finishedAt).not.toBeNull()
      expect(after?.backfill?.rowsSent).toBe(2)
      expect(after?.rowsSent).toBe(3)

      // Finished: another run (between two intervals) sends nothing.
      sent.length = 0
      if (!after) throw new Error('no destination')
      await exports.runOne(after, false)
      expect(sent).toHaveLength(0)
    })
  },
)
