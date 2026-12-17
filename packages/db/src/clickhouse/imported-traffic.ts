import type { ImportedTrafficRow } from '../traffic-import'
import type { ClickHouseClient } from './client'

/** Keeps the rows of one import. */
export async function insertImportedTraffic(
  client: ClickHouseClient,
  ids: { orgId: string; projectId: string; importId: string },
  rows: ImportedTrafficRow[],
) {
  for (let i = 0; i < rows.length; i += 10_000) {
    await client.insert({
      table: 'imported_traffic',
      values: rows.slice(i, i + 10_000).map((row) => ({
        org_id: ids.orgId,
        project_id: ids.projectId,
        import_id: ids.importId,
        ...row,
      })),
      format: 'JSONEachRow',
    })
  }
}

/** The rows of one import go with it, and stop counting at once. */
export async function deleteImportedTraffic(
  client: ClickHouseClient,
  orgId: string,
  importId: string,
) {
  await client.command({
    query: `DELETE FROM imported_traffic WHERE org_id = {org:UUID} AND import_id = {import:UUID}`,
    query_params: { org: orgId, import: importId },
  })
}

/**
 * The first day a product's own page views arrived, in a time zone, or null.
 * Imported days from then on are left out: the two would count the same
 * visits twice while both tools ran.
 */
export async function firstPageviewDay(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  timeZone: string,
): Promise<string | null> {
  const result = await client.query({
    query: `
      SELECT toString(toDate(min(timestamp), {tz:String})) AS day, count() AS n
      FROM events
      WHERE org_id = {org:UUID} AND project_id = {project:UUID}
        AND event IN ('$pageview', '$screen') AND is_bot = 0`,
    query_params: { org: orgId, project: projectId, tz: timeZone },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ day: string; n: string }>()
  return row && Number(row.n) > 0 ? row.day : null
}
