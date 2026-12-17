import type { Db } from './client'

/**
 * The areas a limit can name, in menu order. Security reads the monitors and
 * stands on its own; Result reads Money and Costs, so it opens with both;
 * Incidents (emergencies) is open to everyone who sees the product.
 */
export const ACCESS_AREAS = [
  'uptime',
  'security',
  'seo',
  'traffic',
  'usage',
  'errors',
  'money',
  'costs',
  'logs',
] as const
export type AccessArea = (typeof ACCESS_AREAS)[number]

/**
 * What a member or a viewer is limited to: some products and groups (or every
 * product, `allProducts`), and some areas (`areas`, null for every area). No
 * limit at all (`null` where an `Access` is expected) means every product and
 * every area, which is also what owners and admins always get.
 */
export interface Access {
  projectIds: string[]
  groupIds: string[]
  /** Every product, new ones too: the limit is on areas only. */
  allProducts?: boolean
  /** The areas they open; null or missing: every area. */
  areas?: AccessArea[] | null
}

/** Owners and admins see every product, whatever was saved for them. */
export function seesEverything(role: string): boolean {
  return role.split(',').some((r) => r.trim() === 'owner' || r.trim() === 'admin')
}

const clean = (ids: string[]) => [...new Set(ids.filter(Boolean))].sort()

/** Known areas only, in menu order; null stays null (every area). */
export function cleanAreas(areas: readonly string[] | null | undefined): AccessArea[] | null {
  if (!areas) return null
  return ACCESS_AREAS.filter((a) => areas.includes(a))
}

interface AccessRow {
  project_ids: string[]
  group_ids: string[]
  all_products: boolean
  areas: string[] | null
}

function accessOfRow(row: AccessRow): Access {
  return {
    projectIds: row.project_ids,
    groupIds: row.group_ids,
    allProducts: row.all_products,
    areas: cleanAreas(row.areas),
  }
}

function rowOfAccess(access: Access) {
  const allProducts = access.allProducts === true
  return {
    project_ids: allProducts ? [] : clean(access.projectIds),
    group_ids: allProducts ? [] : clean(access.groupIds),
    all_products: allProducts,
    areas: cleanAreas(access.areas),
  }
}

/** A limit that limits nothing (every product, every area) is no limit. */
function limitsNothing(access: Access): boolean {
  return access.allProducts === true && cleanAreas(access.areas) === null
}

const COLUMNS = ['project_ids', 'group_ids', 'all_products', 'areas'] as const

export async function getMemberAccess(
  db: Db,
  orgId: string,
  userId: string,
): Promise<Access | null> {
  const row = await db
    .selectFrom('member_access')
    .select(COLUMNS)
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .executeTakeFirst()
  return row ? accessOfRow(row) : null
}

/** Every limited person of an organization, by user id. */
export async function listMemberAccess(db: Db, orgId: string): Promise<Map<string, Access>> {
  const rows = await db
    .selectFrom('member_access')
    .select(['user_id', ...COLUMNS])
    .where('org_id', '=', orgId)
    .execute()
  return new Map(rows.map((r) => [r.user_id, accessOfRow(r)]))
}

/** Limits a person to some products, groups and areas, or (`null`) lifts every limit. */
export async function setMemberAccess(
  db: Db,
  orgId: string,
  userId: string,
  access: Access | null,
): Promise<void> {
  if (!access || limitsNothing(access)) {
    await db
      .deleteFrom('member_access')
      .where('org_id', '=', orgId)
      .where('user_id', '=', userId)
      .execute()
    return
  }
  const values = { ...rowOfAccess(access), updated_at: new Date() }
  await db
    .insertInto('member_access')
    .values({ org_id: orgId, user_id: userId, ...values })
    .onConflict((oc) => oc.columns(['org_id', 'user_id']).doUpdateSet(values))
    .execute()
}

/** The limit chosen when inviting; `null` invites to every product and area. */
export async function setInvitationAccess(
  db: Db,
  orgId: string,
  invitationId: string,
  access: Access | null,
): Promise<void> {
  await db.deleteFrom('invitation_access').where('invitation_id', '=', invitationId).execute()
  if (!access || limitsNothing(access)) return
  await db
    .insertInto('invitation_access')
    .values({ invitation_id: invitationId, org_id: orgId, ...rowOfAccess(access) })
    .execute()
}

export async function listInvitationAccess(db: Db, orgId: string): Promise<Map<string, Access>> {
  const rows = await db
    .selectFrom('invitation_access')
    .select(['invitation_id', ...COLUMNS])
    .where('org_id', '=', orgId)
    .execute()
  return new Map(rows.map((r) => [r.invitation_id, accessOfRow(r)]))
}

/**
 * Copies an invitation's limit to the person who takes it, before they join,
 * so there is never a moment where they see every product by mistake. An
 * invitation without a limit clears any old one.
 */
export async function claimInvitationAccess(
  db: Db,
  orgId: string,
  invitationId: string,
  userId: string,
): Promise<void> {
  const row = await db
    .selectFrom('invitation_access')
    .select(COLUMNS)
    .where('invitation_id', '=', invitationId)
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  await setMemberAccess(db, orgId, userId, row ? accessOfRow(row) : null)
}

/**
 * The ids of the products a limit lets someone see today: every product with
 * `allProducts`, otherwise the products named plus the ones in the groups
 * named, among the products that exist.
 */
export function visibleProjectIds(
  access: Access,
  projects: { id: string }[],
  groups: { id: string; project_ids: string[] }[],
): string[] {
  if (access.allProducts) return projects.map((p) => p.id)
  const allowed = new Set(access.projectIds)
  for (const group of groups) {
    if (access.groupIds.includes(group.id)) for (const id of group.project_ids) allowed.add(id)
  }
  return projects.filter((p) => allowed.has(p.id)).map((p) => p.id)
}

/**
 * Whether a limit lets someone open a menu item: an area of `ACCESS_AREAS`,
 * Result (with Money and Costs both), or anything else (always open).
 * `areas` null: every area.
 */
export function opensArea(areas: readonly string[] | null | undefined, item: string): boolean {
  if (!areas) return true
  if (item === 'result') return areas.includes('money') && areas.includes('costs')
  if (!(ACCESS_AREAS as readonly string[]).includes(item)) return true
  return areas.includes(item)
}
