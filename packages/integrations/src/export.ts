import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { type FileStore, S3FileStore } from '@octadash/storage'
import { z } from 'zod'
import { signBody } from './builtin/webhook'

/**
 * Continuous export: where an organization's raw rows go on their own, as
 * they arrive. A webhook takes batches of rows in the body of a POST; an
 * S3-compatible bucket (AWS S3, R2, Backblaze B2, MinIO, Garage) takes one
 * gzipped file per batch. Both get the rows exactly as the one-off export
 * gives them: the product's slug first, then the stored fields, as NDJSON or
 * CSV with a header.
 */
export const EXPORT_DESTINATION_TYPES = ['webhook', 's3'] as const
export type ExportDestinationType = (typeof EXPORT_DESTINATION_TYPES)[number]

/** How often a destination runs: every 5 minutes, every hour, once a day. */
export const EXPORT_INTERVALS = [5, 60, 1440] as const
export type ExportInterval = (typeof EXPORT_INTERVALS)[number]

export const webhookExportConfig = z.object({
  url: z.url({ protocol: /^https?$/ }),
  /** Signs each body with HMAC SHA-256 in X-Octadash-Signature, as alert webhooks do. */
  secret: z.string().min(16).max(200).optional(),
})
export type WebhookExportConfig = z.infer<typeof webhookExportConfig>

export const s3ExportConfig = z.object({
  /** https://s3.us-east-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com */
  endpoint: z.url({ protocol: /^https?$/ }),
  bucket: z
    .string()
    .trim()
    .regex(
      /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
      'A bucket name: 3 to 63 lowercase letters, digits, dots and dashes.',
    ),
  region: z.string().trim().min(1).max(40).default('us-east-1'),
  /** Folder inside the bucket; empty for the root. */
  prefix: z
    .string()
    .trim()
    .max(200)
    .regex(/^[\w.\-/]*$/, 'Letters, digits, dots, dashes, underscores and slashes only.')
    .default(''),
  accessKeyId: z.string().trim().min(1).max(200),
  secretAccessKey: z.string().min(1).max(200),
})
export type S3ExportConfig = z.infer<typeof s3ExportConfig>

/** The fields kept encrypted; they never come back to the browser or an API answer. */
export const EXPORT_SECRET_KEYS: Record<ExportDestinationType, string[]> = {
  webhook: ['secret'],
  s3: ['secretAccessKey'],
}

export const exportConfigSchema = (type: ExportDestinationType) =>
  type === 'webhook' ? webhookExportConfig : s3ExportConfig

/**
 * Rows per POST and per file. A webhook takes small bodies (many receivers
 * stop at a few MB); a file can hold far more, compressed.
 */
export const EXPORT_LIMITS: Record<ExportDestinationType, { rows: number; bytes: number }> = {
  webhook: { rows: 5_000, bytes: 4 * 1024 * 1024 },
  s3: { rows: 100_000, bytes: 64 * 1024 * 1024 },
}

/** One body to deliver: whole rows of one kind, written in one stretch of time. */
export interface ExportBatch {
  destinationId: string
  kind: string
  format: 'ndjson' | 'csv'
  /** `inserted_at` after which (exclusive) and up to which (inclusive) the rows were written. */
  after: string
  upto: string
  /** 0 for the first body of the stretch, 1 for the next... */
  part: number
  rows: number
  /** The records joined by newlines, the CSV header first. */
  body: string
  /**
   * Past data sent from a chosen date: then `after` and `upto` are the rows'
   * own time (`timestamp`, or `at` for payments), not when they were written,
   * and files go under <prefix>/backfill/.
   */
  backfill?: boolean
}

/**
 * The same batch always gets the same id: when a run fails halfway and the
 * next one sends the stretch again, the receiver can tell it already has it.
 */
export function batchId(
  batch: Pick<ExportBatch, 'destinationId' | 'kind' | 'after' | 'upto' | 'part' | 'backfill'>,
) {
  const stretch = `${batch.destinationId}|${batch.kind}|${batch.after}|${batch.upto}|${batch.part}`
  return createHash('sha256')
    .update(batch.backfill ? `backfill|${stretch}` : stretch)
    .digest('hex')
    .slice(0, 32)
}

/** "2026-12-16 03:00:00.123" as "20261216T030000123Z", for file names. */
export const compactTime = (at: string) =>
  `${at.replace(/[-:. ]/g, '').replace(/^(\d{8})/, '$1T')}Z`

/**
 * The file a batch becomes in a bucket:
 * <prefix>/<kind>/<day>/<kind>-<after>-<upto>-<part>.<format>.gz, and a
 * backfill's under <prefix>/backfill/, by the day of its rows.
 */
export function exportKey(prefix: string, batch: ExportBatch): string {
  const folder = `${prefix ? `${prefix.replace(/^\/+|\/+$/g, '')}/` : ''}${batch.backfill ? 'backfill/' : ''}`
  const day = batch.upto.slice(0, 10)
  const ext = batch.format === 'csv' ? 'csv' : 'ndjson'
  return `${folder}${batch.kind}/${day}/${batch.kind}-${compactTime(batch.after)}-${compactTime(batch.upto)}-${batch.part}.${ext}.gz`
}

export interface ExportSender {
  send(batch: ExportBatch): Promise<void>
  /** Delivers a small test (a POST, a file) and throws when it does not go through. */
  test(): Promise<void>
}

export interface ExportContext {
  fetch: typeof fetch
  /** Throws when the address must not be reached (a private network). */
  guard?: (url: URL) => Promise<void>
  /** The bucket to write to; by default one built from the config. Tests pass their own. */
  store?: Pick<FileStore, 'put'>
  timeoutMs?: number
}

export class ExportDeliveryError extends Error {
  override name = 'ExportDeliveryError'
}

const CONTENT_TYPE = { ndjson: 'application/x-ndjson', csv: 'text/csv; charset=utf-8' } as const

export function webhookSender(config: WebhookExportConfig, ctx: ExportContext): ExportSender {
  const post = async (body: string, headers: Record<string, string>) => {
    await ctx.guard?.(new URL(config.url))
    const all: Record<string, string> = { 'user-agent': 'Octadash-Export', ...headers }
    if (config.secret) all['x-octadash-signature'] = signBody(body, config.secret)
    let response: Response
    try {
      response = await ctx.fetch(config.url, {
        method: 'POST',
        headers: all,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(ctx.timeoutMs ?? 30_000),
      })
    } catch (err) {
      throw new ExportDeliveryError(`The webhook did not answer: ${(err as Error).message}`)
    }
    await response.body?.cancel().catch(() => {})
    if (!response.ok) throw new ExportDeliveryError(`The webhook answered ${response.status}.`)
  }
  return {
    send: (batch) =>
      post(batch.body, {
        'content-type': CONTENT_TYPE[batch.format],
        'x-octadash-kind': batch.kind,
        'x-octadash-batch': batchId(batch),
        'x-octadash-rows': String(batch.rows),
        ...(batch.backfill ? { 'x-octadash-backfill': 'true' } : {}),
      }),
    test: () =>
      post(JSON.stringify({ type: 'test', sent_at: new Date().toISOString() }), {
        'content-type': 'application/json',
        'x-octadash-kind': 'test',
      }),
  }
}

export function s3Sender(config: S3ExportConfig, ctx: ExportContext): ExportSender {
  const store =
    ctx.store ??
    new S3FileStore({
      endpoint: config.endpoint,
      bucket: config.bucket,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    })
  const put = async (key: string, body: Uint8Array, type: string) => {
    await ctx.guard?.(new URL(config.endpoint))
    try {
      await store.put(key, body, type)
    } catch (err) {
      throw new ExportDeliveryError(`The bucket refused the file: ${(err as Error).message}`)
    }
  }
  return {
    send: (batch) =>
      put(exportKey(config.prefix, batch), gzipSync(`${batch.body}\n`), 'application/gzip'),
    test: () => {
      const folder = config.prefix ? `${config.prefix.replace(/^\/+|\/+$/g, '')}/` : ''
      return put(
        `${folder}octadash-test.txt`,
        new TextEncoder().encode(
          `Octadash can write here (${new Date().toISOString()}). This file can be deleted.\n`,
        ),
        'text/plain',
      )
    },
  }
}

export function exportSender(
  type: ExportDestinationType,
  config: Record<string, unknown>,
  ctx: ExportContext,
): ExportSender {
  return type === 'webhook'
    ? webhookSender(webhookExportConfig.parse(config), ctx)
    : s3Sender(s3ExportConfig.parse(config), ctx)
}

/**
 * Whole records from a stream of NDJSON or CSV, without their newline. A CSV
 * field may hold a newline inside quotes (a log line, a stack trace), so a CSV
 * record ends only at a newline outside quotes; ClickHouse doubles a quote
 * inside a field, which leaves the count even.
 */
export async function* records(
  stream: AsyncIterable<Uint8Array | string>,
  format: 'ndjson' | 'csv',
): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let pending = ''
  let inQuotes = false
  let scanned = 0
  for await (const chunk of stream) {
    pending += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    let start = 0
    for (let i = scanned; i < pending.length; i++) {
      const char = pending.charCodeAt(i)
      if (format === 'csv' && char === 34) inQuotes = !inQuotes
      else if (char === 10 && !inQuotes) {
        const record = pending.slice(start, i)
        if (record) yield record
        start = i + 1
      }
    }
    pending = pending.slice(start)
    scanned = pending.length
  }
  pending += decoder.decode()
  if (pending) yield pending
}

/**
 * Cuts a stream of records into bodies of at most `limit` rows and about
 * `limit.bytes` (a single huge record still goes, alone). A CSV body repeats
 * the header, so each one reads on its own.
 */
export async function* bodies(
  stream: AsyncIterable<Uint8Array | string>,
  format: 'ndjson' | 'csv',
  limit: { rows: number; bytes: number },
): AsyncGenerator<{ body: string; rows: number }> {
  let header: string | null = null
  let lines: string[] = []
  let bytes = 0
  const flush = () => {
    const body = (header === null ? lines : [header, ...lines]).join('\n')
    const rows = lines.length
    lines = []
    bytes = 0
    return { body, rows }
  }
  for await (const record of records(stream, format)) {
    if (format === 'csv' && header === null) {
      header = record
      continue
    }
    if (lines.length > 0 && (lines.length >= limit.rows || bytes + record.length > limit.bytes)) {
      yield flush()
    }
    lines.push(record)
    bytes += record.length + 1
  }
  if (lines.length > 0) yield flush()
}
