import type { Db } from '@octadash/db'
import * as data from '@octadash/db'
import { requireOrg, sees } from './session'

/**
 * The panel's way to read products: the same calls as `@octadash/db`, limited
 * to the products the signed-in person may see. A member or viewer limited to
 * some products gets a 404 for the others and never finds them in a list.
 * Only for pages and actions of a signed-in person; the MCP and the API act
 * for owners and admins, who see every product.
 */
export async function listProjects(db: Db, orgId: string) {
  const [{ access }, projects] = await Promise.all([requireOrg(), data.listProjects(db, orgId)])
  return projects.filter((p) => sees(access, p.id))
}

export async function getProjectBySlug(db: Db, orgId: string, slug: string) {
  const [{ access }, project] = await Promise.all([
    requireOrg(),
    data.getProjectBySlug(db, orgId, slug),
  ])
  return project && sees(access, project.id) ? project : undefined
}

/** Groups with only the products this person sees; groups left empty are gone. */
export async function listGroups(db: Db, orgId: string) {
  const [{ access }, groups] = await Promise.all([requireOrg(), data.listGroups(db, orgId)])
  if (access === null) return groups
  return groups
    .map((g) => ({ ...g, project_ids: g.project_ids.filter((id) => access.includes(id)) }))
    .filter((g) => g.project_ids.length > 0)
}

export async function getGroupBySlug(db: Db, orgId: string, slug: string) {
  return (await listGroups(db, orgId)).find((group) => group.slug === slug)
}

/** The emergencies among `ids` this person may act on: those of products they see. */
export async function visibleIncidents(db: Db, orgId: string, ids: string[]) {
  const { access } = await requireOrg()
  if (access === null || ids.length === 0) return ids
  const rows = await db
    .selectFrom('incident')
    .select(['id', 'project_id'])
    .where('org_id', '=', orgId)
    .where('id', 'in', ids)
    .execute()
  return rows.filter((r) => access.includes(r.project_id)).map((r) => r.id)
}

/** Whether this person sees the product of an error issue. */
export async function seesIssue(db: Db, orgId: string, issueId: string) {
  const { access } = await requireOrg()
  if (access === null) return true
  const row = await db
    .selectFrom('error_issue')
    .select('project_id')
    .where('org_id', '=', orgId)
    .where('id', '=', issueId)
    .executeTakeFirst()
  return !!row && access.includes(row.project_id)
}
