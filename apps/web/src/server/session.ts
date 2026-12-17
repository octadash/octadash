import { needsSetup } from '@octadash/auth'
import {
  type AccessArea,
  getMemberAccess,
  listGroups,
  listProjects,
  markSeen,
  opensArea,
  seesEverything,
  visibleProjectIds,
} from '@octadash/db'
import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { cache } from 'react'
import { services } from './context'
import { mustTurnOnTwoStep } from './two-step'

export const getViewer = cache(async () => {
  const { auth } = services()
  return auth.api.getSession({ headers: await headers() })
})

export interface OrgSummary {
  id: string
  name: string
  slug: string
  role: string
}

export async function listMemberships(userId: string): Promise<OrgSummary[]> {
  const { db } = services()
  return db
    .selectFrom('auth_member')
    .innerJoin('auth_organization', 'auth_organization.id', 'auth_member.organizationId')
    .select([
      'auth_organization.id',
      'auth_organization.name',
      'auth_organization.slug',
      'auth_member.role',
    ])
    .where('auth_member.userId', '=', userId)
    .orderBy('auth_organization.name')
    .execute()
}

/**
 * For route handlers, which answer with a status instead of a redirect: the
 * signed-in person, their organization and the products they see, or the
 * response to send (401 signed out, 403 in no organization).
 */
export async function signedInOrg(
  /** The area the route reads: a person whose limit leaves it out gets a 404. */
  area?: string,
) {
  const viewer = await getViewer()
  if (!viewer) return new Response(null, { status: 401 })
  const orgs = await listMemberships(viewer.user.id)
  const org = orgs.find((o) => o.id === viewer.session.activeOrganizationId) ?? orgs[0]
  if (!org) return new Response(null, { status: 403 })
  if (await mustTurnOnTwoStep(org.id, viewer.user.id)) return new Response(null, { status: 403 })
  const { access, areas } = await limitsOf(org.id, viewer.user.id, org.role)
  if (area && !opensArea(areas, area)) return new Response(null, { status: 404 })
  return { viewer, org, access, areas }
}

/** Sends the visitor to setup (no account yet) or sign-in (not signed in). */
export async function requireViewer() {
  const viewer = await getViewer()
  if (viewer) return viewer
  redirect((await needsSetup(services().pool)) ? '/setup' : '/sign-in')
}

/** The signed-in user and the organization they are working in. */
export const requireOrg = cache(async () => {
  const viewer = await requireViewer()
  const orgs = await listMemberships(viewer.user.id)
  const active = viewer.session.activeOrganizationId
  const org = orgs.find((o) => o.id === active) ?? orgs[0]
  if (!org) redirect('/no-organization')
  noteSeen(org.id, viewer.user.id)
  const [{ access, areas }, needsTwoStep] = await Promise.all([
    limitsOf(org.id, viewer.user.id, org.role),
    mustTurnOnTwoStep(org.id, viewer.user.id),
  ])
  return { ...viewer, org, orgs, access, areas, needsTwoStep }
})

/**
 * Like requireOrg, for every page and action but the profile's sign-in
 * settings: when the organization requires two-step sign-in and this person
 * has not turned it on, nothing else is open to them.
 */
export async function requireTwoStepDone() {
  const context = await requireOrg()
  // The layout shows only how to turn it on; /all lands there.
  if (context.needsTwoStep) redirect('/all')
  return context
}

/**
 * The ids of the products this person may see, or `null` for every product.
 * Owners and admins see every product; a member or a viewer sees every product
 * unless an owner or admin limited them to some products and groups.
 */
export async function accessOf(
  orgId: string,
  userId: string,
  role: string,
): Promise<string[] | null> {
  return (await limitsOf(orgId, userId, role)).access
}

/**
 * The products (`access`, as `accessOf`) and the areas (`areas`, null for
 * every area) this person may open. Owners and admins open everything.
 */
export async function limitsOf(
  orgId: string,
  userId: string,
  role: string,
): Promise<{ access: string[] | null; areas: AccessArea[] | null }> {
  if (seesEverything(role)) return { access: null, areas: null }
  const { db } = services()
  const limit = await getMemberAccess(db, orgId, userId)
  if (!limit) return { access: null, areas: null }
  const areas = limit.areas ?? null
  if (limit.allProducts) return { access: null, areas }
  const [projects, groups] = await Promise.all([listProjects(db, orgId), listGroups(db, orgId)])
  return { access: visibleProjectIds(limit, projects, groups), areas }
}

/**
 * For the pages of one area (and Result): a person limited to other areas gets
 * "not found", like a product outside their limit.
 */
export async function requireArea(item: string) {
  const context = await requireOrg()
  if (!opensArea(context.areas, item)) notFound()
  return context
}

/** Whether `projectId` is one of the products in `access` (`null`: every product). */
export function sees(access: string[] | null, projectId: string): boolean {
  return access === null || access.includes(projectId)
}

/** How often "Last seen" is written for the same person: at most every 5 minutes. */
const SEEN_EVERY = 5 * 60_000
const seen = new Map<string, number>()

/** Records "Last seen" without slowing the page; a failed write only costs precision. */
function noteSeen(orgId: string, userId: string) {
  const key = `${orgId}:${userId}`
  const now = Date.now()
  if (now - (seen.get(key) ?? 0) < SEEN_EVERY) return
  seen.set(key, now)
  if (seen.size > 10_000) seen.clear()
  markSeen(services().db, orgId, userId).catch(() => seen.delete(key))
}

/**
 * Owners and admins manage products and members; members read and act on what
 * happens (take an emergency, resolve an error); viewers only read.
 */
export function canManage(role: string): boolean {
  return role.split(',').some((r) => r.trim() === 'owner' || r.trim() === 'admin')
}

/** Whether the signed-in person manages this organization (sources, integrations, product setup). */
export async function managesOrg(): Promise<boolean> {
  return canManage((await requireOrg()).org.role)
}

/** Everyone but a viewer acts on emergencies and errors. */
export function canOperate(role: string): boolean {
  return !isViewer(role)
}

/** A viewer only reads: no button changes anything. */
export function isViewer(role: string): boolean {
  const roles = role.split(',').map((r) => r.trim())
  return roles.includes('viewer') && !roles.some((r) => ['owner', 'admin', 'member'].includes(r))
}

/** Like requireOrg, for actions a viewer may not take. */
export async function requireOperator() {
  const context = await requireTwoStepDone()
  if (!canOperate(context.org.role)) throw new Error('A viewer only reads.')
  return context
}

/**
 * Like requireOrg, for the organization's own settings (channels, rules,
 * integrations, usage): a member limited to some products goes to their profile.
 */
export async function requireWholeOrg() {
  const context = await requireTwoStepDone()
  if (context.access !== null) redirect('/settings/profile')
  return context
}

/** Like requireOrg, but sends plain members back to the overview. */
export async function requireManager() {
  const context = await requireTwoStepDone()
  if (!canManage(context.org.role)) redirect('/all')
  return context
}

/** Owners only: deleting the organization and the install's settings. */
export function isOwner(role: string): boolean {
  return role.split(',').some((r) => r.trim() === 'owner')
}
