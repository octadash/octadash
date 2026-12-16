import { randomUUID } from 'node:crypto'
import type { Selectable } from 'kysely'
import {
  CHART_DISPLAYS,
  CHART_PERIODS,
  type ChartInput,
  type ChartMeasure,
  MAX_CHARTS,
  type SavedChart,
} from './chart-rules'
import type { Db } from './client'
import { filtersOf, MAX_FILTERS } from './event-alert-rules'
import type { SavedChartTable } from './schema'

export * from './chart-rules'

function chartOf(row: Selectable<SavedChartTable>): SavedChart {
  return {
    id: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    name: row.name,
    source: row.source,
    subject: row.subject,
    measure: row.measure as ChartMeasure,
    property: row.property,
    filters: filtersOf(row.filters),
    by: row.by,
    display: (CHART_DISPLAYS as readonly string[]).includes(row.display) ? row.display : 'line',
    period: (CHART_PERIODS as readonly string[]).includes(row.period)
      ? (row.period as SavedChart['period'])
      : '7d',
    onOverview: row.on_overview,
    onTv: row.on_tv,
    position: row.position,
    createdBy: row.created_by,
    updatedAt: row.updated_at,
  }
}

/** The charts of these products, in each product's order. */
export async function listCharts(
  db: Db,
  orgId: string,
  projectIds: string[],
  where: { overview?: boolean; tv?: boolean } = {},
): Promise<SavedChart[]> {
  if (projectIds.length === 0) return []
  let query = db
    .selectFrom('saved_chart')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('project_id', 'in', projectIds)
  if (where.overview) query = query.where('on_overview', '=', true)
  if (where.tv) query = query.where('on_tv', '=', true)
  const rows = await query.orderBy('project_id').orderBy('position').orderBy('created_at').execute()
  return rows.map(chartOf)
}

export async function getChart(db: Db, orgId: string, id: string): Promise<SavedChart | null> {
  const row = await db
    .selectFrom('saved_chart')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? chartOf(row) : null
}

const values = (input: ChartInput) => ({
  name: input.name,
  source: input.source,
  subject: input.subject,
  measure: input.measure,
  property: input.measure === 'sum' ? input.property : null,
  filters: JSON.stringify(input.filters.slice(0, MAX_FILTERS)),
  by: input.by,
  display: input.display,
  period: input.period,
  on_overview: input.onOverview,
  on_tv: input.onTv,
})

/** Saves a new chart at the end of the product's list; null when the product already has the most. */
export async function createChart(
  db: Db,
  orgId: string,
  projectId: string,
  input: ChartInput,
  createdBy: string,
): Promise<SavedChart | null> {
  const existing = await db
    .selectFrom('saved_chart')
    .select((eb) => [eb.fn.countAll<string>().as('n'), eb.fn.max('position').as('last')])
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .executeTakeFirst()
  if (Number(existing?.n ?? 0) >= MAX_CHARTS) return null
  const row = await db
    .insertInto('saved_chart')
    .values({
      id: randomUUID(),
      org_id: orgId,
      project_id: projectId,
      ...values(input),
      position: Number(existing?.last ?? -1) + 1,
      created_by: createdBy,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  return chartOf(row)
}

export async function updateChart(
  db: Db,
  orgId: string,
  id: string,
  input: ChartInput,
  at = new Date(),
): Promise<SavedChart | null> {
  const row = await db
    .updateTable('saved_chart')
    .set({ ...values(input), updated_at: at })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()
  return row ? chartOf(row) : null
}

/** Moves a chart one place up or down in its product's list. */
export async function moveChart(
  db: Db,
  orgId: string,
  id: string,
  direction: 'up' | 'down',
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const chart = await trx
      .selectFrom('saved_chart')
      .select(['project_id'])
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .executeTakeFirst()
    if (!chart) return false
    const list = await trx
      .selectFrom('saved_chart')
      .select(['id'])
      .where('org_id', '=', orgId)
      .where('project_id', '=', chart.project_id)
      .orderBy('position')
      .orderBy('created_at')
      .execute()
    const ids = list.map((c) => c.id)
    const i = ids.indexOf(id)
    const j = direction === 'up' ? i - 1 : i + 1
    if (i < 0 || j < 0 || j >= ids.length) return false
    ;[ids[i], ids[j]] = [ids[j] as string, ids[i] as string]
    for (const [position, chartId] of ids.entries()) {
      await trx
        .updateTable('saved_chart')
        .set({ position })
        .where('org_id', '=', orgId)
        .where('id', '=', chartId)
        .execute()
    }
    return true
  })
}

export async function deleteChart(db: Db, orgId: string, id: string): Promise<boolean> {
  const result = await db
    .deleteFrom('saved_chart')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}
