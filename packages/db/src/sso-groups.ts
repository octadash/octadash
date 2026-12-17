import { type Access, cleanAreas } from './member-access'

/**
 * Groups from the company's identity provider deciding what a person gets in
 * Octadash. The same rules serve the groups an SSO sign-in carries (an OpenID
 * claim or a SAML attribute) and the groups SCIM pushes.
 *
 * A rule names one group and gives a role and, for members and viewers, the
 * products and areas they see. Someone in several listed groups gets the sum:
 * the highest role, every product and every area any of them gives. Someone in
 * none gets the provider's default role and no limit.
 */

/** The roles a group can give. Never owner: owners are chosen in the panel. */
export const GROUP_ROLES = ['viewer', 'member', 'admin'] as const
export type GroupRole = (typeof GROUP_ROLES)[number]

const RANK: Record<GroupRole, number> = { viewer: 0, member: 1, admin: 2 }

export interface SsoGroupRule {
  /** The group's name, or its id when the provider sends ids (Microsoft Entra). */
  group: string
  role: GroupRole
  /** What a member or viewer of this group sees; null: every product and area. */
  access: Access | null
}

/** The most rules one organization keeps. */
export const MAX_GROUP_RULES = 100

const key = (group: string) => group.trim().toLowerCase()

const isRole = (value: unknown): value is GroupRole => GROUP_ROLES.includes(value as GroupRole)

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : []

function cleanAccess(value: unknown): Access | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const access: Access = {
    projectIds: ids(raw.projectIds),
    groupIds: ids(raw.groupIds),
    allProducts: raw.allProducts === true,
    areas: cleanAreas(Array.isArray(raw.areas) ? ids(raw.areas) : null),
  }
  return access.allProducts && access.areas === null ? null : access
}

/** Known roles and groups only, one rule per group (the first wins), at most MAX_GROUP_RULES. */
export function cleanGroupRules(value: unknown): SsoGroupRule[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const rules: SsoGroupRule[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const group = typeof raw.group === 'string' ? raw.group.trim().slice(0, 256) : ''
    if (!group || seen.has(key(group)) || !isRole(raw.role)) continue
    seen.add(key(group))
    rules.push({
      group,
      role: raw.role,
      access: raw.role === 'admin' ? null : cleanAccess(raw.access),
    })
    if (rules.length >= MAX_GROUP_RULES) break
  }
  return rules
}

/** The rules as stored (a JSON text column); anything unreadable is no rules. */
export function parseGroupRules(text: string | null | undefined): SsoGroupRule[] {
  if (!text) return []
  try {
    return cleanGroupRules(JSON.parse(text))
  } catch {
    return []
  }
}

/**
 * The group names a claim or attribute holds: a list, one name, or a
 * comma-separated text (some providers flatten lists that way).
 */
export function groupsIn(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  return [
    ...new Set(
      list
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ]
}

/** The rules whose group the person is in (names compared without case). */
export function matchingRules(rules: SsoGroupRule[], groups: string[]): SsoGroupRule[] {
  const mine = new Set(groups.map(key))
  return rules.filter((r) => mine.has(key(r.group)))
}

export interface GroupGrant {
  role: GroupRole
  /** null: every product and every area. */
  access: Access | null
}

/** What several matching rules give together, or null when none matched. */
export function combineRules(matched: SsoGroupRule[]): GroupGrant | null {
  if (matched.length === 0) return null
  const role = matched.reduce<GroupRole>(
    (best, r) => (RANK[r.role] > RANK[best] ? r.role : best),
    'viewer',
  )
  if (role === 'admin' || matched.some((r) => r.access === null)) return { role, access: null }
  const limits = matched.map((r) => r.access as Access)
  const allProducts = limits.some((a) => a.allProducts === true)
  const areas = limits.some((a) => !a.areas)
    ? null
    : cleanAreas(limits.flatMap((a) => a.areas ?? []))
  if (allProducts && areas === null) return { role, access: null }
  return {
    role,
    access: {
      projectIds: allProducts ? [] : [...new Set(limits.flatMap((a) => a.projectIds))].sort(),
      groupIds: allProducts ? [] : [...new Set(limits.flatMap((a) => a.groupIds))].sort(),
      allProducts,
      areas,
    },
  }
}

/** Shortcut: the grant for a person's groups under the rules. */
export function grantFor(rules: SsoGroupRule[], groups: string[]): GroupGrant | null {
  return combineRules(matchingRules(rules, groups))
}
