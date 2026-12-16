import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { readDays, readSplit, searchConsole, searchConsoleError, siteName } from './search-console'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyFile = JSON.stringify({
  type: 'service_account',
  project_id: 'octadash-search',
  private_key_id: 'def456',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  // A different email than Google Play's test, so the token cache never mixes them.
  client_email: 'octadash@octadash-search.iam.gserviceaccount.com',
})
const config = { serviceAccount: keyFile }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A fetch that answers Google's token address and records every other call. */
function google(answer: (url: string, body: unknown) => Response) {
  const calls: { url: string; body: unknown; auth: string | null }[] = []
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init?.body))
      expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
      const payload = JSON.parse(
        Buffer.from(String(form.get('assertion')).split('.')[1] ?? '', 'base64url').toString(),
      ) as { scope: string }
      expect(payload.scope).toBe('https://www.googleapis.com/auth/webmasters.readonly')
      return json({ access_token: 'token-1', expires_in: 3600 })
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, body, auth: new Headers(init?.headers).get('authorization') })
    return answer(url, body)
  }) as typeof globalThis.fetch
  return { fetch: fake, calls }
}

describe('Search Console', () => {
  it('names a property as a person reads it', () => {
    expect(siteName('sc-domain:example.com')).toBe('example.com')
    expect(siteName('https://www.example.com/')).toBe('www.example.com')
    expect(siteName('http://example.com/blog/')).toBe('example.com/blog')
  })

  it('lists the sites it can read, leaving out unverified ones', async () => {
    const { fetch, calls } = google(() =>
      json({
        siteEntry: [
          { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteRestrictedUser' },
          { siteUrl: 'https://old.example.com/', permissionLevel: 'siteUnverifiedUser' },
          { siteUrl: 'https://shop.example.com/', permissionLevel: 'siteOwner' },
        ],
      }),
    )
    expect(await searchConsole.sites(config, { fetch })).toEqual([
      { siteUrl: 'sc-domain:example.com', permission: 'siteRestrictedUser' },
      { siteUrl: 'https://shop.example.com/', permission: 'siteOwner' },
    ])
    expect(calls[0]).toMatchObject({
      url: 'https://www.googleapis.com/webmasters/v3/sites',
      auth: 'Bearer token-1',
    })
  })

  it('asks for days of web search and keeps each as a row', async () => {
    const { fetch, calls } = google(() =>
      json({
        rows: [
          { keys: ['2026-12-10'], clicks: 12, impressions: 340, ctr: 12 / 340, position: 8.4 },
          { keys: ['2026-12-11'], clicks: 9, impressions: 300, ctr: 0.03, position: 9.1 },
        ],
      }),
    )
    const rows = await searchConsole.days(
      config,
      { fetch },
      'sc-domain:example.com',
      '2026-12-10',
      '2026-12-11',
    )
    expect(calls[0]?.url).toBe(
      'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query',
    )
    expect(calls[0]?.body).toEqual({
      startDate: '2026-12-10',
      endDate: '2026-12-11',
      dimensions: ['date'],
      type: 'web',
      rowLimit: 25000,
    })
    expect(rows).toEqual([
      {
        date: '2026-12-10',
        dims: {},
        metrics: { clicks: 12, impressions: 340, ctr: 12 / 340, position: 8.4 },
      },
      {
        date: '2026-12-11',
        dims: {},
        metrics: { clicks: 9, impressions: 300, ctr: 0.03, position: 9.1 },
      },
    ])
  })

  it('splits one day by query, keeping the top rows', async () => {
    const { fetch, calls } = google(() =>
      json({ rows: [{ keys: ['pricing'], clicks: 3, impressions: 40, ctr: 0.075, position: 2 }] }),
    )
    const rows = await searchConsole.split(
      config,
      { fetch },
      'https://www.example.com/',
      '2026-12-10',
      'queries',
    )
    expect(calls[0]?.body).toMatchObject({
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      dimensions: ['query'],
      rowLimit: 1000,
    })
    expect(rows).toEqual([
      {
        date: '2026-12-10',
        dims: { query: 'pricing' },
        metrics: { clicks: 3, impressions: 40, ctr: 0.075, position: 2 },
      },
    ])
  })

  it('says what to do when the API is off or the account was not added', () => {
    const off = searchConsoleError(
      403,
      JSON.stringify({
        error: {
          message: 'Google Search Console API has not been used in project 123 before',
          details: [{ reason: 'SERVICE_DISABLED' }],
        },
      }),
    )
    expect(off).toContain('searchconsole.googleapis.com')
    const denied = searchConsoleError(
      403,
      JSON.stringify({ error: { message: 'User does not have sufficient permission' } }),
    )
    expect(denied).toContain('Users and permissions')
  })

  it('reports a key Google refuses as not signed in', async () => {
    const refusing = (async () =>
      json(
        { error: 'invalid_grant', error_description: 'Invalid JWT' },
        400,
      )) as typeof globalThis.fetch
    // Another key: the first one's token is cached by the tests above.
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    const refused = JSON.stringify({
      ...JSON.parse(keyFile),
      private_key: other.export({ type: 'pkcs8', format: 'pem' }).toString(),
    })
    const result = await searchConsole.check({ serviceAccount: refused }, { fetch: refusing })
    expect(result.signedIn).toBe(false)
    expect(result.message).toContain('invalid_grant')
  })

  it('reads rows without keys as nothing', () => {
    expect(readDays([{ clicks: 1 }])).toEqual([])
    expect(readSplit([{ clicks: 1 }], '2026-12-10', 'page')).toEqual([])
  })
})
