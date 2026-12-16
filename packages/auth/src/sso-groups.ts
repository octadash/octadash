import {
  type Access,
  cleanGroupRules,
  dbFromPool,
  type GroupGrant,
  grantFor,
  groupsIn,
  parseGroupRules,
  type SsoGroupRule,
  setMemberAccess,
} from '@octadash/db'
import type pg from 'pg'

/**
 * Groups of the identity provider, on sign-in: the groups claim (OpenID
 * Connect) or attribute (SAML) is read under `octadashGroups` (the
 * provider's mapping, set by saveSsoGroups), and the organization's rules
 * (packages/db/src/sso-groups.ts) turn them into a role and a limit.
 */

/** Where the plugin puts the groups it reads (mapping.extraFields). */
export const GROUPS_FIELD = 'octadashGroups'

/** The claim most providers use when told to send groups. */
export const DEFAULT_GROUPS_CLAIM = 'groups'

export interface SsoGroupSettings {
  /** The claim or attribute that holds the groups; empty: groups are not read. */
  claim: string
  /** People in no listed group can't sign in through the provider. */
  required: boolean
  rules: SsoGroupRule[]
}

interface ProviderGroups extends SsoGroupSettings {
  orgId: string
  defaultRole: string
}

interface GroupsRow {
  organizationId: string
  defaultRole: string | null
  groupsClaim: string | null
  groupsRequired: boolean | null
  groupRules: string | null
}

const GROUP_COLUMNS = `"organizationId", "defaultRole", "groupsClaim", "groupsRequired", "groupRules"`

function toGroups(row: GroupsRow): ProviderGroups {
  return {
    orgId: row.organizationId,
    defaultRole: row.defaultRole ?? 'member',
    claim: row.groupsClaim ?? '',
    required: row.groupsRequired === true,
    rules: parseGroupRules(row.groupRules),
  }
}

/** The provider's group settings, by its id in the callback address. */
export async function groupsOfProvider(
  pool: pg.Pool,
  providerId: string,
): Promise<ProviderGroups | null> {
  const { rows } = await pool.query<GroupsRow>(
    `select ${GROUP_COLUMNS} from auth_sso_provider where "providerId" = $1`,
    [providerId],
  )
  return rows[0] ? toGroups(rows[0]) : null
}

/**
 * The organization's group settings. Without single sign-on: no rules, and
 * people the directory adds are members.
 */
export async function groupsOfOrg(pool: pg.Pool, orgId: string): Promise<ProviderGroups> {
  const { rows } = await pool.query<GroupsRow>(
    `select ${GROUP_COLUMNS} from auth_sso_provider where "organizationId" = $1
      order by "providerId" limit 1`,
    [orgId],
  )
  return rows[0]
    ? toGroups(rows[0])
    : { orgId, defaultRole: 'member', claim: '', required: false, rules: [] }
}

/**
 * Saves which claim holds the groups, whether a listed group is required and
 * the rules, and maps the claim into the provider's configuration so the
 * plugin reads it on the next sign-in.
 */
export async function saveSsoGroups(
  pool: pg.Pool,
  orgId: string,
  input: { claim: string; required: boolean; rules: SsoGroupRule[] },
): Promise<ProviderGroups | null> {
  const claim = input.claim.trim().slice(0, 256)
  const rules = cleanGroupRules(input.rules)
  const { rows } = await pool.query<{
    id: string
    oidcConfig: string | null
    samlConfig: string | null
  }>(
    `select id, "oidcConfig", "samlConfig" from auth_sso_provider where "organizationId" = $1
      order by "providerId" limit 1`,
    [orgId],
  )
  const row = rows[0]
  if (!row) return null
  await pool.query(
    `update auth_sso_provider
        set "groupsClaim" = $2, "groupsRequired" = $3, "groupRules" = $4,
            "oidcConfig" = $5, "samlConfig" = $6
      where id = $1`,
    [
      row.id,
      claim,
      input.required && rules.length > 0,
      JSON.stringify(rules),
      withGroupsMapping(row.oidcConfig, claim),
      withGroupsMapping(row.samlConfig, claim),
    ],
  )
  return groupsOfOrg(pool, orgId)
}

/** The groups a sign-in carried: under the mapped field, or the raw claim (SAML attributes). */
export function signInGroups(info: Record<string, unknown> | undefined, claim: string): string[] {
  if (!info) return []
  const mapped = info[GROUPS_FIELD]
  return groupsIn(mapped !== undefined ? mapped : claim ? info[claim] : undefined)
}

/** The provider's configuration JSON with the groups claim mapped in (or out). */
export function withGroupsMapping(config: string | null, claim: string): string | null {
  if (!config) return config
  const parsed = JSON.parse(config) as {
    mapping?: { extraFields?: Record<string, string> } & Record<string, unknown>
  }
  const extraFields = { ...(parsed.mapping?.extraFields ?? {}) }
  if (claim) extraFields[GROUPS_FIELD] = claim
  else delete extraFields[GROUPS_FIELD]
  const mapping = { ...(parsed.mapping ?? {}), extraFields }
  if (Object.keys(extraFields).length === 0)
    delete (mapping as { extraFields?: unknown }).extraFields
  const next = { ...parsed, mapping }
  if (Object.keys(mapping).length === 0) delete (next as { mapping?: unknown }).mapping
  return JSON.stringify(next)
}

/**
 * Applies what the groups give to a person already in the organization (or
 * about to join): the role (never touching an owner) and the limit. Nothing
 * changes while the organization has no rules.
 */
export async function applyGroupGrant(
  pool: pg.Pool,
  input: { orgId: string; userId: string; grant: GroupGrant | null; defaultRole: string },
): Promise<void> {
  const { rows } = await pool.query<{ id: string; role: string }>(
    `select id, role from auth_member where "organizationId" = $1 and "userId" = $2`,
    [input.orgId, input.userId],
  )
  const member = rows[0]
  if (member?.role.split(',').includes('owner')) return
  const role = input.grant?.role ?? input.defaultRole
  if (member && member.role !== role) {
    await pool.query(`update auth_member set role = $2 where id = $1`, [member.id, role])
  }
  const access: Access | null = role === 'admin' ? null : (input.grant?.access ?? null)
  await setMemberAccess(dbFromPool(pool), input.orgId, input.userId, access)
}

/** The grant for a sign-in's groups under the provider's rules, or null without rules. */
export function signInGrant(settings: SsoGroupSettings, info: Record<string, unknown> | undefined) {
  return grantFor(settings.rules, signInGroups(info, settings.claim))
}
