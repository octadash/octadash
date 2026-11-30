import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  appStoreConnect,
  appStoreToken,
  parseTable,
  pemOf,
  readReport,
  readsAsKey,
} from './app-store-connect'

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const config = { issuerId: 'issuer-uuid', keyId: 'ABC123DEFG', privateKey: pem }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('App Store Connect', () => {
  it('signs an ES256 token Apple can check with the key', () => {
    const now = Date.UTC(2026, 10, 30, 12)
    const token = appStoreToken(config, now)
    const [h, p, s] = token.split('.') as [string, string, string]
    const header = JSON.parse(Buffer.from(h, 'base64url').toString())
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString())
    expect(header).toEqual({ alg: 'ES256', kid: 'ABC123DEFG', typ: 'JWT' })
    expect(payload).toEqual({
      iss: 'issuer-uuid',
      iat: now / 1000,
      exp: now / 1000 + 900,
      aud: 'appstoreconnect-v1',
    })
    const ok = verify(
      'sha256',
      Buffer.from(`${h}.${p}`),
      { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(s, 'base64url'),
    )
    expect(ok).toBe(true)
  })

  it('takes the key with or without its first and last lines', () => {
    const body = pem
      .split('\n')
      .filter((l) => l && !l.startsWith('-----'))
      .join('')
    expect(readsAsKey(pem)).toBe(true)
    expect(readsAsKey(body)).toBe(true)
    expect(pemOf(body)).toContain('-----BEGIN PRIVATE KEY-----')
    expect(readsAsKey('not a key')).toBe(false)
  })

  it('reads tab or comma separated reports by column name, numbers apart', () => {
    expect(parseTable('a\tb\n1\t"x\ty"\n')).toEqual([
      ['a', 'b'],
      ['1', 'x\ty'],
    ])
    expect(parseTable('a,b\r\n"say ""hi""",2')).toEqual([
      ['a', 'b'],
      ['say "hi"', '2'],
    ])
    const rows = readReport(
      [
        'Date\tApp Name\tApp Apple Identifier\tEvent\tSource Type\tTerritory\tCounts\tUnique Counts',
        '2026-11-30\tExample\t123\tImpression\tApp Store search\tBR\t120\t90',
        '2026-11-29\tExample\t123\tPage view\tWeb referrer\tUS\t7\t6',
        '\t\t\t\t\t\t\t',
      ].join('\n'),
    )
    expect(rows).toEqual([
      {
        date: '2026-11-30',
        dims: {
          'App Name': 'Example',
          'App Apple Identifier': '123',
          Event: 'Impression',
          'Source Type': 'App Store search',
          Territory: 'BR',
        },
        metrics: { Counts: 120, 'Unique Counts': 90 },
      },
      {
        date: '2026-11-29',
        dims: {
          'App Name': 'Example',
          'App Apple Identifier': '123',
          Event: 'Page view',
          'Source Type': 'Web referrer',
          Territory: 'US',
        },
        metrics: { Counts: 7, 'Unique Counts': 6 },
      },
    ])
  })

  it('lists apps page by page and asks for reports with the token', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      if (url.includes('/v1/apps?') && !url.includes('cursor'))
        return json({
          data: [{ id: '1', attributes: { name: 'One', bundleId: 'com.one', sku: 'ONE' } }],
          links: { next: 'https://api.appstoreconnect.apple.com/v1/apps?cursor=x' },
        })
      if (url.includes('cursor')) return json({ data: [{ id: '2', attributes: { name: 'Two' } }] })
      if (url.endsWith('/v1/analyticsReportRequests'))
        return json({ data: { id: 'req-1', attributes: { accessType: 'ONGOING' } } }, 201)
      return json({ errors: [{ title: 'Not found' }] }, 404)
    }) as typeof globalThis.fetch
    const apps = await appStoreConnect.apps(config, { fetch })
    expect(apps).toEqual([
      { id: '1', name: 'One', bundleId: 'com.one', sku: 'ONE' },
      { id: '2', name: 'Two', bundleId: '', sku: '' },
    ])
    const auth = new Headers(calls[0]?.init?.headers).get('authorization') ?? ''
    expect(auth.startsWith('Bearer ')).toBe(true)
    const request = await appStoreConnect.request(config, { fetch }, '1', 'ONGOING')
    expect(request).toEqual({ id: 'req-1', access: 'ONGOING', stopped: false })
    const sent = JSON.parse(String(calls.at(-1)?.init?.body))
    expect(sent).toEqual({
      data: {
        type: 'analyticsReportRequests',
        attributes: { accessType: 'ONGOING' },
        relationships: { app: { data: { type: 'apps', id: '1' } } },
      },
    })
  })

  it('says what Apple said when it refuses', async () => {
    const fetch = (async () =>
      json(
        {
          errors: [
            { title: 'The API key in use does not allow this request', detail: 'Admin needed' },
          ],
        },
        403,
      )) as unknown as typeof globalThis.fetch
    await expect(appStoreConnect.request(config, { fetch }, '1', 'ONGOING')).rejects.toThrow(
      'The API key in use does not allow this request: Admin needed',
    )
  })

  it('downloads a file only when its size and checksum match', async () => {
    const file = gzipSync(Buffer.from('Date\tApp Version\tCrashes\n2026-11-30\t1.0\t3\n'))
    const fetch = (async () =>
      new Response(file, { status: 200 })) as unknown as typeof globalThis.fetch
    const segment = {
      id: 's',
      url: 'https://files.example/0.csv.gz',
      checksum: createHash('md5').update(file).digest('hex'),
      sizeInBytes: file.length,
    }
    expect(await appStoreConnect.download(segment, { fetch })).toEqual([
      { date: '2026-11-30', dims: { 'App Version': '1.0' }, metrics: { Crashes: 3 } },
    ])
    await expect(
      appStoreConnect.download({ ...segment, checksum: 'beef' }, { fetch }),
    ).rejects.toThrow('checksum')
  })
})
