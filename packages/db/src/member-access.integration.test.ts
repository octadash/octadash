import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { createGroup, listGroups } from './groups'
import {
  claimInvitationAccess,
  getMemberAccess,
  listInvitationAccess,
  setInvitationAccess,
  setMemberAccess,
  visibleProjectIds,
} from './member-access'
import { migrateToLatest } from './migrate'
import { createProject, deleteProject, listProjects } from './projects'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000f1'
const user = '00000000-0000-4000-8000-0000000000f2'
const invitation = '00000000-0000-4000-8000-0000000000f3'

describe.skipIf(!url)('member access (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })

  const clear = async () => {
    await db.deleteFrom('member_access').where('org_id', '=', org).execute()
    await db.deleteFrom('invitation_access').where('org_id', '=', org).execute()
    await db.deleteFrom('product_group').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
  }
  beforeAll(async () => {
    await migrateToLatest(db)
    await clear()
  })
  afterAll(async () => {
    await clear()
    await pool.end()
  })

  it('limits a person to products and groups, and a deleted product never opens everything', async () => {
    const a = await createProject(db, org, { name: 'Kitebox' })
    const b = await createProject(db, org, { name: 'Lumen' })
    const c = await createProject(db, org, { name: 'Orbita' })
    const group = await createGroup(db, org, { name: 'Clientes', projectIds: [b.id] })

    expect(await getMemberAccess(db, org, user)).toBeNull()
    await setMemberAccess(db, org, user, { projectIds: [a.id, a.id], groupIds: [group.id] })
    const access = await getMemberAccess(db, org, user)
    expect(access).toEqual({
      projectIds: [a.id],
      groupIds: [group.id],
      allProducts: false,
      areas: null,
    })

    const see = async () =>
      visibleProjectIds(
        access ?? { projectIds: [], groupIds: [] },
        await listProjects(db, org),
        await listGroups(db, org),
      )
    expect((await see()).sort()).toEqual([a.id, b.id].sort())
    expect(await see()).not.toContain(c.id)

    await deleteProject(db, org, a.id)
    expect(await see()).toEqual([b.id])
    expect(await getMemberAccess(db, org, user)).not.toBeNull()

    await setMemberAccess(db, org, user, null)
    expect(await getMemberAccess(db, org, user)).toBeNull()
  })

  it('limits areas, with every product or some', async () => {
    const projects = await listProjects(db, org)
    await setMemberAccess(db, org, user, {
      projectIds: ['ignored'],
      groupIds: [],
      allProducts: true,
      areas: ['money', 'errors', 'nonsense' as never],
    })
    const access = await getMemberAccess(db, org, user)
    expect(access).toEqual({
      projectIds: [],
      groupIds: [],
      allProducts: true,
      areas: ['errors', 'money'],
    })
    expect(visibleProjectIds(access ?? { projectIds: [], groupIds: [] }, projects, [])).toEqual(
      projects.map((p) => p.id),
    )
    // Every product and every area is no limit at all.
    await setMemberAccess(db, org, user, {
      projectIds: [],
      groupIds: [],
      allProducts: true,
      areas: null,
    })
    expect(await getMemberAccess(db, org, user)).toBeNull()
  })

  it('copies an invitation limit to the person who takes it', async () => {
    const [project] = await listProjects(db, org)
    await setInvitationAccess(db, org, invitation, {
      projectIds: [project?.id ?? ''],
      groupIds: [],
    })
    expect((await listInvitationAccess(db, org)).get(invitation)?.projectIds).toEqual([project?.id])
    await claimInvitationAccess(db, org, invitation, user)
    expect(await getMemberAccess(db, org, user)).toEqual({
      projectIds: [project?.id],
      groupIds: [],
      allProducts: false,
      areas: null,
    })

    await setInvitationAccess(db, org, invitation, null)
    await claimInvitationAccess(db, org, invitation, user)
    expect(await getMemberAccess(db, org, user)).toBeNull()
  })
})
