import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { GA_PAGE_ROWS, runGaReport } from './google-analytics'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyFile = JSON.stringify({
  type: 'service_account',
  project_id: 'octadash-ga',
  private_key_id: 'ga1',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  client_email: 'octadash@octadash-ga.iam.gserviceaccount.com',
})

function fakeGoogle(answer: (body: Record<string, unknown>) => Response) {
  const asked: Record<string, unknown>[] = []
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      return Response.json({ access_token: 'token', expires_in: 3600 })
    }
    expect(String(url)).toBe(
      'https://analyticsdata.googleapis.com/v1beta/properties/123456789:runReport',
    )
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token')
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    asked.push(body)
    return answer(body)
  }) as typeof globalThis.fetch
  return { fetch, asked }
}

const request = {
  dimensions: ['date', 'pagePath'],
  metrics: ['totalUsers', 'screenPageViews'],
  startDate: '2015-08-14',
  endDate: '2024-03-31',
}

describe('Google Analytics Data API', () => {
  it('reads every page of a report', async () => {
    const google = fakeGoogle((body) => {
      const offset = Number(body.offset)
      return Response.json({
        rowCount: GA_PAGE_ROWS + 1,
        rows: [
          {
            dimensionValues: [{ value: '20240301' }, { value: offset ? '/b' : '/a' }],
            metricValues: [{ value: '3' }, { value: '7' }],
          },
        ],
      })
    })
    const rows = await runGaReport(keyFile, '123456789', request, { fetch: google.fetch })
    expect(rows).toEqual([
      { dimensions: ['20240301', '/a'], metrics: [3, 7] },
      { dimensions: ['20240301', '/b'], metrics: [3, 7] },
    ])
    expect(google.asked.map((b) => b.offset)).toEqual([0, GA_PAGE_ROWS])
    expect(google.asked[0]).toMatchObject({
      dateRanges: [{ startDate: '2015-08-14', endDate: '2024-03-31' }],
      dimensions: [{ name: 'date' }, { name: 'pagePath' }],
      metrics: [{ name: 'totalUsers' }, { name: 'screenPageViews' }],
    })
  })

  it('says what to do when the account cannot read the property', async () => {
    const google = fakeGoogle(() =>
      Response.json(
        { error: { message: 'User does not have sufficient permissions' } },
        { status: 403 },
      ),
    )
    await expect(
      runGaReport(keyFile, '123456789', request, { fetch: google.fetch }),
    ).rejects.toThrow(/Property access management/)
  })

  it('refuses a file that is not a service account key', async () => {
    await expect(
      runGaReport('{"type":"user"}', '123456789', request, { fetch: globalThis.fetch }),
    ).rejects.toThrow(/service account/)
  })
})
