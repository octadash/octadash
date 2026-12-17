import { googleAccessToken, googleError, serviceAccountOf } from '../stores/google-play'
import { StoreApiError } from '../stores/types'
import type { IntegrationContext } from '../types'

/**
 * Reads Google Analytics 4 reports through the Data API, as the service
 * account the owner added to the property (Viewer is enough). Used once per
 * import of history: the key is not kept.
 * https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport
 */

const API = 'https://analyticsdata.googleapis.com/v1beta'
const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly'
/** Rows per page; the API takes up to 250,000. */
export const GA_PAGE_ROWS = 100_000

export interface GaReportRequest {
  dimensions: string[]
  metrics: string[]
  /** "2024-01-31" */
  startDate: string
  endDate: string
}

interface ApiResponse {
  rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[]
  rowCount?: number
}

/** Google's answer in words a person can act on. */
export function analyticsError(status: number, text: string): string {
  if (/has not been used in project|it is disabled|SERVICE_DISABLED/i.test(text)) {
    return 'The Google Analytics Data API is off in the Google Cloud project of the service account. Turn it on at https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com and import again.'
  }
  if (status === 403) {
    return 'The service account cannot read this property. In Google Analytics › Admin › Property access management, add its email as Viewer.'
  }
  return googleError(status, text)
}

/** Every row of one report, page after page. */
export async function runGaReport(
  serviceAccount: string,
  propertyId: string,
  request: GaReportRequest,
  ctx: IntegrationContext,
): Promise<{ dimensions: string[]; metrics: number[] }[]> {
  const account = serviceAccountOf(serviceAccount)
  if (!account) throw new StoreApiError('the JSON file is not a service account key', 0)
  if (!/^\d{5,15}$/.test(propertyId)) throw new StoreApiError('not a property id', 0)
  const out: { dimensions: string[]; metrics: number[] }[] = []
  for (let offset = 0; ; offset += GA_PAGE_ROWS) {
    const token = await googleAccessToken(account, SCOPE, ctx)
    const response = await ctx.fetch(`${API}/properties/${propertyId}:runReport`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        dateRanges: [{ startDate: request.startDate, endDate: request.endDate }],
        dimensions: request.dimensions.map((name) => ({ name })),
        metrics: request.metrics.map((name) => ({ name })),
        limit: GA_PAGE_ROWS,
        offset,
        keepEmptyRows: false,
      }),
      signal: ctx.signal,
    })
    const text = await response.text()
    if (!response.ok)
      throw new StoreApiError(analyticsError(response.status, text), response.status)
    const body = (text ? JSON.parse(text) : {}) as ApiResponse
    for (const row of body.rows ?? []) {
      out.push({
        dimensions: (row.dimensionValues ?? []).map((v) => v.value ?? ''),
        metrics: (row.metricValues ?? []).map((v) => Number(v.value ?? 0) || 0),
      })
    }
    const total = body.rowCount ?? 0
    if (!body.rows?.length || offset + GA_PAGE_ROWS >= total) break
  }
  return out
}
