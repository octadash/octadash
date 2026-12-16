import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  bucketOf,
  decodeReport,
  googleAssertion,
  googleError,
  googlePlay,
  packagesOf,
  playFileOf,
  readIssues,
  readPlayReport,
  readVitalsRows,
  serviceAccountOf,
} from './google-play'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const keyFile = JSON.stringify({
  type: 'service_account',
  project_id: 'octadash-play',
  private_key_id: 'abc123',
  private_key: pem,
  client_email: 'octadash@octadash-play.iam.gserviceaccount.com',
  token_uri: 'https://evil.example/token',
})
const config = {
  serviceAccount: keyFile,
  bucket: 'pubsite_prod_rev_0123456789',
  packages: [],
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** UTF-16 LE with its byte order mark, as Play writes the bucket. */
const utf16 = (text: string) =>
  Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])

describe('Google Play', () => {
  it('reads a service account key file and refuses anything else', () => {
    expect(serviceAccountOf(keyFile)).toEqual({
      clientEmail: 'octadash@octadash-play.iam.gserviceaccount.com',
      privateKey: pem,
      keyId: 'abc123',
      projectId: 'octadash-play',
    })
    expect(serviceAccountOf('{"type":"authorized_user"}')).toBeNull()
    expect(serviceAccountOf('not json')).toBeNull()
    expect(
      serviceAccountOf(
        JSON.stringify({ type: 'service_account', client_email: 'a@b', private_key: 'x' }),
      ),
    ).toBeNull()
  })

  it('signs an RS256 assertion for Google, always to its own token address', () => {
    const account = serviceAccountOf(keyFile)
    if (!account) throw new Error('no account')
    const now = Date.UTC(2026, 11, 1, 12)
    const token = googleAssertion(account, 'scope-a', now)
    const [h, p, s] = token.split('.') as [string, string, string]
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
      kid: 'abc123',
    })
    expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toEqual({
      iss: 'octadash@octadash-play.iam.gserviceaccount.com',
      scope: 'scope-a',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now / 1000,
      exp: now / 1000 + 3600,
    })
    expect(
      verify(
        'sha256',
        Buffer.from(`${h}.${p}`),
        createPublicKey(privateKey),
        Buffer.from(s, 'base64url'),
      ),
    ).toBe(true)
  })

  it('finds the bucket however it was pasted, and the package names', () => {
    expect(bucketOf('gs://pubsite_prod_rev_0123456789')).toBe('pubsite_prod_rev_0123456789')
    expect(bucketOf('gs://pubsite_prod_0123456789/stats/installs/')).toBe('pubsite_prod_0123456789')
    expect(bucketOf('pubsite_prod_rev_42')).toBe('pubsite_prod_rev_42')
    expect(bucketOf('gs://my-bucket')).toBeNull()
    expect(packagesOf('com.example.app, com.example.other\nnot a package com.example.app')).toEqual(
      ['com.example.app', 'com.example.other'],
    )
  })

  it('names each bucket file by report, app, month and breakdown', () => {
    expect(playFileOf('stats/installs/installs_com.my_app.x_202611_app_version.csv')).toEqual({
      name: 'stats/installs/installs_com.my_app.x_202611_app_version.csv',
      kind: 'installs',
      packageName: 'com.my_app.x',
      month: '202611',
      dimension: 'app_version',
      report: 'installs_app_version',
    })
    expect(
      playFileOf('stats/store_performance/store_performance_com.a.b_202611_traffic_source.csv')
        ?.report,
    ).toBe('store_performance_traffic_source')
    expect(playFileOf('reviews/reviews_com.a.b_202611.csv')).toMatchObject({
      kind: 'reviews',
      packageName: 'com.a.b',
      report: 'reviews',
    })
    expect(playFileOf('stats/installs/crashes_com.a.b_202611_overview.csv')).toBeNull()
    expect(playFileOf('sales/salesreport_202611.zip')).toBeNull()
  })

  it('reads UTF-16 files with and without the mark, and UTF-8', () => {
    expect(decodeReport(utf16('Date,Package Name\n'))).toBe('Date,Package Name\n')
    expect(decodeReport(Buffer.from('Date,x', 'utf16le'))).toBe('Date,x')
    expect(decodeReport(Buffer.from('﻿Date,x', 'utf8'))).toBe('Date,x')
  })

  it('keeps every column, numbers apart, and leaves NA out', () => {
    const installs = readPlayReport(
      'Date,Package Name,Country,Daily Device Installs,Daily Device Uninstalls,Active Device Installs\n2026-11-29,com.a.b,BR,12,3,1500\n2026-11-30,com.a.b,US,1,0,20\n',
      'installs',
    )
    expect(installs).toEqual([
      {
        date: '2026-11-29',
        dims: { 'Package Name': 'com.a.b', Country: 'BR' },
        metrics: {
          'Daily Device Installs': 12,
          'Daily Device Uninstalls': 3,
          'Active Device Installs': 1500,
        },
      },
      {
        date: '2026-11-30',
        dims: { 'Package Name': 'com.a.b', Country: 'US' },
        metrics: {
          'Daily Device Installs': 1,
          'Daily Device Uninstalls': 0,
          'Active Device Installs': 20,
        },
      },
    ])
    const ratings = readPlayReport(
      'Date,Package Name,Daily Average Rating,Total Average Rating\n2026-11-30,com.a.b,NA,4.52\n',
      'ratings',
    )
    expect(ratings[0]?.metrics).toEqual({ 'Total Average Rating': 4.52 })
  })

  it('reads reviews by the day they were written, text and time kept', () => {
    const rows = readPlayReport(
      'Package Name,App Version Code,Reviewer Language,Review Submit Date and Time,Star Rating,Review Text\ncom.a.b,12,pt,2026-11-30T19:12:32Z,5,"Ótimo, sem falhas"\n',
      'reviews',
    )
    expect(rows).toEqual([
      {
        date: '2026-11-30',
        dims: {
          'Package Name': 'com.a.b',
          'App Version Code': '12',
          'Reviewer Language': 'pt',
          'Review Submit Date and Time': '2026-11-30T19:12:32Z',
          'Review Text': 'Ótimo, sem falhas',
        },
        metrics: { 'Star Rating': 5 },
      },
    ])
  })

  it('reads vitals rows and issues', () => {
    expect(
      readVitalsRows([
        {
          startTime: { year: 2026, month: 11, day: 3 },
          dimensions: [{ dimension: 'versionCode', int64Value: '42' }],
          metrics: [
            { metric: 'crashRate', decimalValue: { value: '0.0123' } },
            { metric: 'distinctUsers', decimalValue: { value: '1000' } },
          ],
        },
      ]),
    ).toEqual([
      {
        date: '2026-11-03',
        dims: { versionCode: '42' },
        metrics: { crashRate: 0.0123, distinctUsers: 1000 },
      },
    ])
    expect(
      readIssues(
        [{ name: 'apps/a/errorIssues/1', type: 'CRASH', errorReportCount: '7' }],
        '2026-12-01',
      ),
    ).toMatchObject([{ date: '2026-12-01', dims: { type: 'CRASH' }, metrics: { errorReports: 7 } }])
  })

  it('says how to turn the Reporting API on', () => {
    const message = googleError(
      403,
      JSON.stringify({
        error: {
          message:
            'Google Play Developer Reporting API has not been used in project 1 before or it is disabled.',
          status: 'PERMISSION_DENIED',
          details: [{ reason: 'SERVICE_DISABLED' }],
        },
      }),
      { clientEmail: 'a@b', privateKey: '', keyId: '', projectId: 'octadash-play' },
    )
    expect(message).toContain('playdeveloperreporting.googleapis.com?project=octadash-play')
  })

  it('checks the key, the bucket and the vitals, and lists files page by page', async () => {
    const asked: string[] = []
    const csv = utf16('Date,Package Name,Daily Crashes,Daily ANRs\n2026-11-30,com.a.b,2,1\n')
    const fetchFake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      asked.push(`${init?.method ?? 'GET'} ${url}`)
      if (url === 'https://oauth2.googleapis.com/token')
        return json({ access_token: 'tok', expires_in: 3600 })
      expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe(
        'Bearer tok',
      )
      if (url.includes('apps:search'))
        return json(
          {
            error: {
              message: 'API has not been used in project 1',
              details: [{ reason: 'SERVICE_DISABLED' }],
            },
          },
          403,
        )
      if (url.includes('maxResults=1&')) return json({})
      if (url.includes('alt=media')) return new Response(csv)
      if (url.includes('prefix=stats%2Fcrashes%2F') && !url.includes('pageToken'))
        return json({
          items: [
            {
              name: 'stats/crashes/crashes_com.a.b_202611_overview.csv',
              generation: '1764460800000000',
              updated: '2026-11-30T10:00:00.000Z',
              size: String(csv.length),
              md5Hash: createHash('md5').update(csv).digest('base64'),
            },
          ],
          nextPageToken: 'p2',
        })
      if (url.includes('pageToken=p2'))
        return json({ items: [{ name: 'stats/crashes/README.txt', generation: '1' }] })
      return json({})
    }) as typeof fetch
    const ctx = { fetch: fetchFake }
    const check = await googlePlay.check(config, ctx)
    expect(check.ok).toBe(true)
    expect(check.vitals).toContain('Reporting API is off')
    const files = await googlePlay.files(config, ctx)
    expect(files).toEqual([
      expect.objectContaining({
        report: 'crashes_overview',
        packageName: 'com.a.b',
        updated: '2026-11-30',
        generation: '1764460800000000',
      }),
    ])
    const rows = await googlePlay.download(config, ctx, files[0] as (typeof files)[number])
    expect(rows).toEqual([
      {
        date: '2026-11-30',
        dims: { 'Package Name': 'com.a.b' },
        metrics: { 'Daily Crashes': 2, 'Daily ANRs': 1 },
      },
    ])
    expect(asked.some((a) => a.includes('evil.example'))).toBe(false)
  })

  it('reads files Google stored gzipped, served decompressed or not', async () => {
    const csv = utf16('Date,Package Name,Daily Crashes,Daily ANRs\n2026-11-30,com.a.b,2,1\n')
    const packed = gzipSync(csv)
    const file = {
      name: 'stats/crashes/crashes_com.a.b_202611_overview.csv',
      generation: '1',
      updated: '2026-11-30',
      size: packed.length,
      md5: createHash('md5').update(packed).digest('base64'),
      contentEncoding: 'gzip',
      kind: 'crashes' as const,
      packageName: 'com.a.b',
      month: '202611',
      dimension: 'overview',
      report: 'crashes_overview',
    }
    const expected = [
      {
        date: '2026-11-30',
        dims: { 'Package Name': 'com.a.b' },
        metrics: { 'Daily Crashes': 2, 'Daily ANRs': 1 },
      },
    ]
    for (const body of [csv, packed]) {
      const fetchFake = (async (input: string | URL | Request) => {
        const url = String(input)
        if (url.endsWith('/token')) return json({ access_token: 'tok3', expires_in: 3600 })
        return new Response(body)
      }) as typeof fetch
      const other = { ...config, serviceAccount: keyFile.replace('abc123', 'gz') }
      expect(await googlePlay.download(other, { fetch: fetchFake }, file)).toEqual(expected)
    }
  })

  it('tells the person what to do when the bucket refuses', async () => {
    const fetchFake = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/token')) return json({ access_token: 'tok2', expires_in: 3600 })
      if (url.includes('apps:search')) return json({ apps: [] })
      return json({ error: { message: 'does not have storage.objects.list access' } }, 403)
    }) as typeof fetch
    const other = { ...config, bucket: 'pubsite_prod_rev_999' }
    const check = await googlePlay.check(
      { ...other, serviceAccount: keyFile.replace('abc123', 'other') },
      { fetch: fetchFake },
    )
    expect(check).toMatchObject({ ok: false, signedIn: true })
    expect(check.message).toContain('Users and permissions')
  })
})
