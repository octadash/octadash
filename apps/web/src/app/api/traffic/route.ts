import {
  getGroupBySlug,
  getOrganizationSettings,
  getProjectBySlug,
  listGoals,
  listProjects,
  type TrafficDimension,
  trafficBreakdown,
} from '@octadash/db'
import { parseChoice } from '@/lib/period'
import { FILTER_DIMENSIONS, parseFilters, TRAFFIC_DEFAULT, trafficPeriod } from '@/lib/traffic'
import { services } from '@/server/context'
import { sees, signedInOrg } from '@/server/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Rows per "Load more". */
const PAGE = 50
/** A CSV export carries at most this many rows. */
const CSV_MAX = 10_000

function csvCell(value: string | number) {
  const text = String(value)
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/**
 * "Details" of a Traffic list: every value of one dimension, with search, more
 * rows on demand and a CSV export. Same scope, period and filters as the page.
 * `scope` is `all`, `g:<group>` or `p:<product>`.
 */
export async function GET(request: Request) {
  const signed = await signedInOrg('traffic')
  if (signed instanceof Response) return signed
  const { org, access } = signed

  const url = new URL(request.url)
  const dimension = url.searchParams.get('dimension') ?? ''
  if (!(FILTER_DIMENSIONS as readonly string[]).includes(dimension)) {
    return Response.json({ error: 'dimension' }, { status: 400 })
  }
  const { db, clickhouse } = services()
  const scope = url.searchParams.get('scope') ?? 'all'
  let projectIds: string[] | null = null
  if (scope.startsWith('g:')) {
    const group = await getGroupBySlug(db, org.id, scope.slice(2))
    if (!group) return new Response(null, { status: 404 })
    projectIds = group.project_ids
  } else if (scope.startsWith('p:')) {
    const project = await getProjectBySlug(db, org.id, scope.slice(2))
    if (!project) return new Response(null, { status: 404 })
    projectIds = [project.id]
  } else {
    projectIds = (await listProjects(db, org.id)).map((p) => p.id)
  }
  projectIds = projectIds.filter((id) => sees(access, id))
  if (projectIds.length === 0) return new Response(null, { status: 404 })

  const settings = await getOrganizationSettings(db, org.id)
  const period = trafficPeriod(
    parseChoice(Object.fromEntries(url.searchParams), TRAFFIC_DEFAULT),
    new Date(),
    settings.timeZone,
  )
  const csv = url.searchParams.get('format') === 'csv'
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
  const rows = await trafficBreakdown(
    clickhouse,
    {
      orgId: org.id,
      projectIds,
      from: period.from,
      to: period.to,
      timeZone: settings.timeZone,
      filters: parseFilters(url.searchParams.getAll('f')),
      goals: await listGoals(db, org.id, projectIds),
      imported: true,
    },
    dimension as TrafficDimension,
    {
      limit: csv ? CSV_MAX : PAGE + 1,
      offset: csv ? 0 : offset,
      search: (url.searchParams.get('search') ?? '').slice(0, 200),
      byProduct: projectIds.length > 1,
    },
  )

  if (csv) {
    const names = new Map((await listProjects(db, org.id)).map((p) => [p.id, p.name]))
    const bounce = rows.some((r) => r.bounce !== undefined)
    const seconds = rows.some((r) => r.seconds !== undefined)
    const lines = [
      [
        dimension,
        ...(projectIds.length > 1 && ['page', 'entry', 'exit'].includes(dimension)
          ? ['product']
          : []),
        'visitors',
        'pageviews',
        ...(bounce ? ['bounce_rate'] : []),
        ...(seconds ? ['seconds_on_page'] : []),
      ].join(','),
      ...rows.map((row) =>
        [
          dimension === 'product' ? (names.get(row.value) ?? row.value) : row.value,
          ...(row.product !== undefined ? [names.get(row.product) ?? row.product] : []),
          row.visitors,
          row.pageviews,
          ...(bounce ? [row.bounce ?? ''] : []),
          ...(seconds ? [row.seconds ?? ''] : []),
        ]
          .map(csvCell)
          .join(','),
      ),
    ]
    return new Response(`${lines.join('\n')}\n`, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="traffic-${dimension}.csv"`,
      },
    })
  }
  return Response.json({ rows: rows.slice(0, PAGE), more: rows.length > PAGE })
}
