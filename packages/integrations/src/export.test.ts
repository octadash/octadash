import { createHmac } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import {
  batchId,
  bodies,
  type ExportBatch,
  exportKey,
  records,
  s3ExportConfig,
  s3Sender,
  webhookSender,
} from './export'

async function* chunks(...parts: string[]) {
  for (const part of parts) yield new TextEncoder().encode(part)
}

async function all<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of iterable) out.push(item)
  return out
}

const batch: ExportBatch = {
  destinationId: 'd1',
  kind: 'logs',
  format: 'ndjson',
  after: '2026-12-16 03:00:00.000',
  upto: '2026-12-16 03:05:00.123',
  part: 0,
  rows: 2,
  body: '{"a":1}\n{"a":2}',
}

describe('records', () => {
  it('splits NDJSON on newlines, across chunk boundaries', async () => {
    expect(await all(records(chunks('{"a":1}\n{"a"', ':2}\n{"a":3}'), 'ndjson'))).toEqual([
      '{"a":1}',
      '{"a":2}',
      '{"a":3}',
    ])
  })

  it('keeps a CSV field with a newline inside quotes in one record', async () => {
    const csv = '"product","body"\n"pagebird","line one\nline two"\n"lumen","say ""hi""\n"\n'
    expect(await all(records(chunks(csv.slice(0, 30), csv.slice(30)), 'csv'))).toEqual([
      '"product","body"',
      '"pagebird","line one\nline two"',
      '"lumen","say ""hi""\n"',
    ])
  })

  it('decodes a character split between chunks', async () => {
    const bytes = new TextEncoder().encode('{"name":"São"}\n')
    async function* split() {
      yield bytes.slice(0, 11)
      yield bytes.slice(11)
    }
    expect(await all(records(split(), 'ndjson'))).toEqual(['{"name":"São"}'])
  })
})

describe('bodies', () => {
  it('cuts at the row limit and repeats the CSV header in each body', async () => {
    const csv = '"product","n"\n"a",1\n"a",2\n"a",3\n'
    const out = await all(bodies(chunks(csv), 'csv', { rows: 2, bytes: 1_000 }))
    expect(out).toEqual([
      { body: '"product","n"\n"a",1\n"a",2', rows: 2 },
      { body: '"product","n"\n"a",3', rows: 1 },
    ])
  })

  it('cuts at the byte limit, and a record bigger than the limit still goes alone', async () => {
    const big = `{"x":"${'y'.repeat(50)}"}`
    const out = await all(
      bodies(chunks(`{"a":1}\n${big}\n{"a":2}\n`), 'ndjson', { rows: 100, bytes: 20 }),
    )
    expect(out.map((b) => b.rows)).toEqual([1, 1, 1])
    expect(out[1]?.body).toBe(big)
  })

  it('gives nothing for an empty stream', async () => {
    expect(await all(bodies(chunks(''), 'ndjson', { rows: 10, bytes: 10 }))).toEqual([])
    expect(await all(bodies(chunks('"product"\n'), 'csv', { rows: 10, bytes: 10 }))).toEqual([])
  })
})

describe('webhook export', () => {
  it('posts the rows with their kind, a stable batch id and a signature', async () => {
    const fetch = vi.fn(async () => new Response('ok'))
    const guard = vi.fn(async () => {})
    const secret = 'a-secret-of-sixteen+'
    await webhookSender({ url: 'https://example.com/in', secret }, { fetch, guard }).send(batch)
    expect(guard).toHaveBeenCalledWith(new URL('https://example.com/in'))
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    const headers = init.headers as Record<string, string>
    expect(url).toBe('https://example.com/in')
    expect(init.body).toBe(batch.body)
    expect(init.redirect).toBe('manual')
    expect(headers['content-type']).toBe('application/x-ndjson')
    expect(headers['x-octadash-kind']).toBe('logs')
    expect(headers['x-octadash-rows']).toBe('2')
    expect(headers['x-octadash-batch']).toBe(batchId(batch))
    expect(headers['x-octadash-signature']).toBe(
      `sha256=${createHmac('sha256', secret).update(batch.body).digest('hex')}`,
    )
  })

  it('fails on an answer that is not 2xx, a redirect included', async () => {
    for (const status of [500, 302]) {
      const fetch = vi.fn(async () => new Response(null, { status }))
      await expect(
        webhookSender({ url: 'https://example.com/in' }, { fetch }).send(batch),
      ).rejects.toThrow(`answered ${status}`)
    }
  })

  it('does not post when the guard refuses the address', async () => {
    const fetch = vi.fn(async () => new Response('ok'))
    const guard = vi.fn(async () => {
      throw new Error('private address')
    })
    await expect(
      webhookSender({ url: 'http://10.0.0.1/in' }, { fetch, guard }).test(),
    ).rejects.toThrow('private address')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('s3 export', () => {
  it('writes one gzipped file per batch under the folder, kind and day', async () => {
    const put = vi.fn(async () => {})
    const config = s3ExportConfig.parse({
      endpoint: 'https://s3.example.com',
      bucket: 'my-exports',
      prefix: '/octadash/',
      accessKeyId: 'AKIA',
      secretAccessKey: 'shh',
    })
    expect(config.region).toBe('us-east-1')
    await s3Sender(config, { fetch, store: { put } }).send({ ...batch, part: 1 })
    const [key, body, type] = put.mock.calls[0] as unknown as [string, Uint8Array, string]
    expect(key).toBe(
      'octadash/logs/2026-12-16/logs-20261216T030000000Z-20261216T030500123Z-1.ndjson.gz',
    )
    expect(type).toBe('application/gzip')
    expect(gunzipSync(body).toString()).toBe(`${batch.body}\n`)
  })

  it('names CSV files .csv.gz and puts them at the root without a folder', () => {
    expect(exportKey('', { ...batch, format: 'csv' })).toBe(
      'logs/2026-12-16/logs-20261216T030000000Z-20261216T030500123Z-0.csv.gz',
    )
  })

  it('puts past data sent from a date under backfill/', () => {
    expect(exportKey('octadash', { ...batch, backfill: true })).toBe(
      'octadash/backfill/logs/2026-12-16/logs-20261216T030000000Z-20261216T030500123Z-0.ndjson.gz',
    )
  })

  it('refuses a bucket name S3 would refuse', () => {
    const base = { endpoint: 'https://s3.example.com', accessKeyId: 'a', secretAccessKey: 'b' }
    expect(s3ExportConfig.safeParse({ ...base, bucket: 'My_Bucket' }).success).toBe(false)
    expect(s3ExportConfig.safeParse({ ...base, bucket: 'ok-bucket.1' }).success).toBe(true)
  })
})

describe('batchId', () => {
  it('is the same for the same stretch and part, and differs otherwise', () => {
    expect(batchId(batch)).toBe(batchId({ ...batch }))
    expect(batchId(batch)).not.toBe(batchId({ ...batch, part: 1 }))
    expect(batchId(batch)).not.toBe(batchId({ ...batch, upto: '2026-12-16 03:05:00.124' }))
    // A backfill's stretch is the rows' own time: it never shares an id with the export's.
    expect(batchId(batch)).not.toBe(batchId({ ...batch, backfill: true }))
  })
})
