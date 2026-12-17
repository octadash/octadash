import { type ImportedKind, type ImportedTrafficRow, sourceHost } from './traffic-import'
import { umamiSystem } from './traffic-import-umami'

/**
 * Google Analytics 4's history, read from the Data API by day: one report per
 * kind of row, each with the dimensions and metrics it needs
 * (https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema).
 * GA counts in the property's time zone. Its sessions stand for Octadash's
 * visits, a bounce is a session that was not engaged (GA4's own definition)
 * and duration is the average session duration times the sessions. GA has no
 * exit page, so exit pages stay Octadash's own.
 */

const VISIT_METRICS = [
  'totalUsers',
  'screenPageViews',
  'sessions',
  'engagedSessions',
  'averageSessionDuration',
]
const VIEW_METRICS = ['totalUsers', 'screenPageViews']

export const GA_REPORTS: Record<
  Exclude<ImportedKind, 'exit'>,
  { dimensions: string[]; metrics: string[] }
> = {
  total: { dimensions: ['date'], metrics: VISIT_METRICS },
  page: { dimensions: ['date', 'pagePath'], metrics: VIEW_METRICS },
  entry: { dimensions: ['date', 'landingPage'], metrics: VISIT_METRICS },
  source: {
    dimensions: ['date', 'sessionSource', 'sessionMedium', 'sessionCampaignName'],
    metrics: VISIT_METRICS,
  },
  country: { dimensions: ['date', 'countryId'], metrics: VIEW_METRICS },
  device: { dimensions: ['date', 'deviceCategory'], metrics: VIEW_METRICS },
  browser: { dimensions: ['date', 'browser'], metrics: VIEW_METRICS },
  os: { dimensions: ['date', 'operatingSystem'], metrics: VIEW_METRICS },
  event: { dimensions: ['date', 'eventName'], metrics: ['totalUsers', 'eventCount'] },
  title: { dimensions: ['date', 'pagePath', 'pageTitle'], metrics: VIEW_METRICS },
  region: { dimensions: ['date', 'region'], metrics: VIEW_METRICS },
  city: { dimensions: ['date', 'city'], metrics: VIEW_METRICS },
  screen: { dimensions: ['date', 'screenResolution'], metrics: VIEW_METRICS },
  language: { dimensions: ['date', 'language'], metrics: VIEW_METRICS },
}

export type GaReportKind = keyof typeof GA_REPORTS

/** One row of a report: the dimension values and metric values, in the order asked. */
export interface GaRow {
  dimensions: string[]
  metrics: number[]
}

/** Events GA collects by itself, which the totals already count as views and visits. */
const AUTOMATIC_EVENTS = new Set(['page_view', 'session_start', 'first_visit', 'user_engagement'])

/** Mediums whose source is the site that sent the visit, not a tagged campaign. */
const UNTAGGED = new Set(['', '(none)', 'organic', 'referral', '(not set)'])

const BROWSERS: Record<string, string> = {
  'safari (in-app)': 'Safari',
  'samsung internet': 'Samsung Internet',
  'microsoft edge': 'Edge',
  yabrowser: 'Yandex',
}

const DEVICES: Record<string, string> = { desktop: 'desktop', mobile: 'mobile', tablet: 'tablet' }

/** GA's placeholders for "nothing" ((not set), (other), (direct)…) as empty. */
export function gaValue(value: string | undefined): string {
  const text = (value ?? '').trim()
  return /^\(.*\)$/.test(text) ? '' : text
}

/** "20240301" as "2024-03-01", or null. */
export function gaDay(value: string | undefined): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec((value ?? '').trim())
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null
}

const cut = (value: string, max = 1000) => value.slice(0, max)

/** The rows of every report, as Traffic reads imported history. */
export function gaRows(reports: Partial<Record<GaReportKind, GaRow[]>>): ImportedTrafficRow[] {
  const rows: ImportedTrafficRow[] = []
  const eventsByDay = new Map<string, number>()
  for (const [kind, list] of Object.entries(reports) as [GaReportKind, GaRow[]][]) {
    const spec = GA_REPORTS[kind]
    for (const row of list) {
      const dims = Object.fromEntries(spec.dimensions.map((d, i) => [d, row.dimensions[i] ?? '']))
      const m = Object.fromEntries(spec.metrics.map((name, i) => [name, row.metrics[i] ?? 0]))
      const day = gaDay(dims.date)
      if (!day) continue
      const sessions = Math.round(m.sessions ?? 0)
      const base: ImportedTrafficRow = {
        day,
        kind,
        value: '',
        referrer_host: '',
        utm_source: '',
        utm_medium: '',
        utm_campaign: '',
        visitors: Math.round(m.totalUsers ?? 0),
        pageviews: Math.round(m.screenPageViews ?? 0),
        visits: sessions,
        bounces: Math.max(0, sessions - Math.round(m.engagedSessions ?? 0)),
        duration: Math.round((m.averageSessionDuration ?? 0) * sessions),
        events: 0,
        raw: JSON.stringify({ tool: 'google-analytics', ...dims, ...m }).slice(0, 4000),
      }
      switch (kind) {
        case 'total':
          break
        case 'page':
        case 'entry':
          base.value = cut(gaValue(dims.pagePath ?? dims.landingPage) || '/')
          break
        case 'title':
          base.value = cut(gaValue(dims.pagePath) || '/')
          break
        case 'source': {
          const source = gaValue(dims.sessionSource)
          const medium = gaValue(dims.sessionMedium)
          base.referrer_host = source ? cut(sourceHost(source, ''), 300) : ''
          if (!UNTAGGED.has(medium.toLowerCase())) {
            base.utm_source = cut(source, 300)
            base.utm_medium = cut(medium, 300)
            base.utm_campaign = cut(gaValue(dims.sessionCampaignName), 300)
          }
          break
        }
        case 'country': {
          const code = gaValue(dims.countryId).toUpperCase()
          base.value = /^[A-Z]{2}$/.test(code) ? code : ''
          break
        }
        case 'device':
          base.value = DEVICES[gaValue(dims.deviceCategory).toLowerCase()] ?? ''
          break
        case 'browser': {
          const name = cut(gaValue(dims.browser), 100)
          base.value = BROWSERS[name.toLowerCase()] ?? name
          break
        }
        case 'os':
          base.value = umamiSystem(gaValue(dims.operatingSystem))
          break
        case 'event': {
          const name = gaValue(dims.eventName)
          if (!name || AUTOMATIC_EVENTS.has(name)) continue
          base.value = cut(name, 200)
          base.events = Math.round(m.eventCount ?? 0)
          eventsByDay.set(day, (eventsByDay.get(day) ?? 0) + base.events)
          break
        }
        case 'region':
          base.value = cut(gaValue(dims.region), 100)
          break
        case 'city':
          base.value = cut(gaValue(dims.city), 200)
          break
        case 'screen':
          base.value = cut(gaValue(dims.screenResolution), 50)
          break
        case 'language':
          base.value = cut(gaValue(dims.language), 50)
          break
      }
      rows.push(base)
    }
  }
  for (const row of rows) {
    if (row.kind === 'total') row.events = eventsByDay.get(row.day) ?? 0
  }
  return rows
}

/** The property id from what a person pasted: "123456789", "properties/123456789" or a GA address with "p123456789". */
export function gaPropertyId(text: string): string | null {
  const value = text.trim()
  const match =
    /^(?:properties\/)?(\d{5,15})$/.exec(value) ?? /[/#]p(\d{5,15})(?:[/?#]|$)/.exec(value)
  return match?.[1] ?? null
}
