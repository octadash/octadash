import type { Db } from './client'

/**
 * The products and groups a member or a viewer is limited to. `null` means
 * every product, which is also what owners and admins always get.
 */
export interface Access {
  projectIds: string[]
  groupIds: string[]
}

/** Owners and admins see every product, whatever was saved for them. */
export function seesEverything(role: string): boolean {
  return role.split(',').some((r) => r.trim() === 'owner' || r.trim() === 'admin')
}

const clean = (ids: string[]) => [...new Set(ids.filter(Boolean))].sort()

export async function getMemberAccess(
  db: Db,
  orgId: string,
  userId: string,
): Promise<Access | null> {
  const row = await db
    .selectFrom('member_access')
    .select(['project_ids', 'group_ids'])
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .executeTakeFirst()
  return row ? { projectIds: row.project_ids, groupIds: row.group_ids } : null
}

/** Every limited person of an organization, by user id. */
export async function listMemberAccess(db: Db, orgId: string): Promise<Map<string, Access>> {
  const rows = await db
    .selectFrom('member_access')
    .select(['user_id', 'project_ids', 'group_ids'])
    .where('org_id', '=', orgId)
    .execute()
  return new Map(rows.map((r) => [r.user_id, { projectIds: r.project_ids, groupIds: r.group_ids }]))
}

/** Limits a person to some products and groups, or (`null`) lets them see every product. */
export async function setMemberAccess(
  db: Db,
  orgId: string,
  userId: string,
  access: Access | null,
): Promise<void> {
  if (!access) {
    await db
      .deleteFrom('member_access')
      .where('org_id', '=', orgId)
      .where('user_id', '=', userId)
      .execute()
    return
  }
  const values = {
    project_ids: clean(access.projectIds),
    group_ids: clean(access.groupIds),
    updated_at: new Date(),
  }
  await db
    .insertInto('member_access')
    .values({ org_id: orgId, user_id: userId, ...values })
    .onConflict((oc) => oc.columns(['org_id', 'user_id']).doUpdateSet(values))
    .execute()
}

/** The limit chosen when inviting; `null` invites to every product. */
export async function setInvitationAccess(
  db: Db,
  orgId: string,
  invitationId: string,
  access: Access | null,
): Promise<void> {
  await db.deleteFrom('invitation_access').where('invitation_id', '=', invitationId).execute()
  if (!access) return
  await db
    .insertInto('invitation_access')
    .values({
      invitation_id: invitationId,
      org_id: orgId,
      project_ids: clean(access.projectIds),
      group_ids: clean(access.groupIds),
    })
    .execute()
}

export async function listInvitationAccess(db: Db, orgId: string): Promise<Map<string, Access>> {
  const rows = await db
    .selectFrom('invitation_access')
    .select(['invitation_id', 'project_ids', 'group_ids'])
    .where('org_id', '=', orgId)
    .execute()
  return new Map(
    rows.map((r) => [r.invitation_id, { projectIds: r.project_ids, groupIds: r.group_ids }]),
  )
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
    .select(['project_ids', 'group_ids'])
    .where('invitation_id', '=', invitationId)
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  await setMemberAccess(
    db,
    orgId,
    userId,
    row ? { projectIds: row.project_ids, groupIds: row.group_ids } : null,
  )
}

/**
 * The ids of the products a limit lets someone see today: the products named
 * plus the ones in the groups named, among the products that exist.
 */
export function visibleProjectIds(
  access: Access,
  projects: { id: string }[],
  groups: { id: string; project_ids: string[] }[],
): string[] {
  const allowed = new Set(access.projectIds)
  for (const group of groups) {
    if (access.groupIds.includes(group.id)) for (const id of group.project_ids) allowed.add(id)
  }
  return projects.filter((p) => allowed.has(p.id)).map((p) => p.id)
}
