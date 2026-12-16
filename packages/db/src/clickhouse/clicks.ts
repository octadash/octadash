import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'

/**
 * Clicks the browser script captures where a product turned them on
 * (`project.click_capture`), in PostHog's names: `$autocapture` for a click
 * on a link, button or other control, `$rageclick` for three clicks within a
 * second in one spot, `$dead_click` for a click after which nothing changed.
 * Each carries the element's text (`$el_text`, never a field's value) and a
 * short selector (`$selector`). Bots are left out.
 */

export const CLICK_KINDS = ['$autocapture', '$rageclick', '$dead_click'] as const
export type ClickKind = (typeof CLICK_KINDS)[number]

export interface ClickScope {
  orgId: string
  projectIds: string[]
  from: Date
  to: Date
  /** Only this page (a path); null or left out, every page. */
  path?: string | null
}

export interface ClickedElement {
  path: string
  /** Short selector: tag, id and up to two classes. */
  selector: string
  /** What the element says (its aria-label or text); empty when it says nothing kept. */
  text: string
  /** Where a link goes, without the query. */
  href: string
  clicks: number
  visitors: number
  sessions: number
}

export interface ClickedPage {
  path: string
  clicks: number
  rage: number
  dead: number
}

export interface ClickReport {
  totals: { clicks: number; rage: number; dead: number; visitors: number }
  /** Pages with the most clicks (rage and dead included), most first. The chosen page is always there. */
  pages: ClickedPage[]
  /** The most clicked controls. */
  top: ClickedElement[]
  /** Where people clicked three times or more within a second. */
  rage: ClickedElement[]
  /** Clicks after which nothing on the page changed. */
  dead: ClickedElement[]
}

const VISITOR = `if(distinct_id != '', distinct_id, visitor_id)`
const WHERE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
  AND event IN {kinds:Array(String)} AND is_bot = 0`

function params(scope: ClickScope) {
  return {
    org: scope.orgId,
    projects: scope.projectIds,
    from: toClickHouseTime(scope.from),
    to: toClickHouseTime(scope.to),
    kinds: [...CLICK_KINDS],
    page: scope.path ?? '',
  }
}

/** The clicks of the scope: totals, the busiest pages and, on the chosen page or all, the elements. */
export async function clickReport(
  client: ClickHouseClient,
  scope: ClickScope,
  limit = 20,
  pages = 20,
): Promise<ClickReport> {
  const report: ClickReport = {
    totals: { clicks: 0, rage: 0, dead: 0, visitors: 0 },
    pages: [],
    top: [],
    rage: [],
    dead: [],
  }
  if (scope.projectIds.length === 0) return report
  const query = params(scope)
  const [pageRows, elementRows] = await Promise.all([
    client
      .query({
        query: `
          SELECT * FROM (
            SELECT grouping(path) != 0 AS whole,
              if(whole, '', path) AS page,
              countIf(event = '$autocapture') AS clicks,
              countIf(event = '$rageclick') AS rage,
              countIf(event = '$dead_click') AS dead,
              uniq(${VISITOR}) AS visitors
            FROM events
            WHERE ${WHERE}
            GROUP BY GROUPING SETS ((), (path))
          )
          ORDER BY whole DESC, page = {page:String} DESC, clicks + rage + dead DESC, page
          LIMIT {limit:UInt32}`,
        query_params: { ...query, limit: pages + 1 },
        format: 'JSONEachRow',
      })
      .then((r) => r.json<Record<string, string | number>>()),
    client
      .query({
        query: `
          SELECT event, path,
            JSONExtractString(properties, '$selector') AS selector,
            JSONExtractString(properties, '$el_text') AS text,
            any(JSONExtractString(properties, '$href')) AS href,
            count() AS clicks,
            uniq(${VISITOR}) AS visitors,
            uniq(session_id) AS sessions
          FROM events
          WHERE ${WHERE} AND ({page:String} = '' OR path = {page:String})
          GROUP BY event, path, selector, text
          ORDER BY clicks DESC, visitors DESC, path, selector, text
          LIMIT {limit:UInt32} BY event`,
        query_params: { ...query, limit },
        format: 'JSONEachRow',
      })
      .then((r) => r.json<Record<string, string | number>>()),
  ])
  for (const row of pageRows) {
    if (Number(row.whole)) {
      report.totals = {
        clicks: Number(row.clicks),
        rage: Number(row.rage),
        dead: Number(row.dead),
        visitors: Number(row.visitors),
      }
    } else {
      report.pages.push({
        path: String(row.page),
        clicks: Number(row.clicks),
        rage: Number(row.rage),
        dead: Number(row.dead),
      })
    }
  }
  for (const row of elementRows) {
    const element: ClickedElement = {
      path: String(row.path),
      selector: String(row.selector),
      text: String(row.text),
      href: String(row.href),
      clicks: Number(row.clicks),
      visitors: Number(row.visitors),
      sessions: Number(row.sessions),
    }
    if (row.event === '$autocapture') report.top.push(element)
    else if (row.event === '$rageclick') report.rage.push(element)
    else report.dead.push(element)
  }
  return report
}
