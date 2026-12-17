import { scim } from '@better-auth/scim'
import {
  dbFromPool,
  findScimToken,
  grantFor,
  recordAudit,
  scimConnectionId,
  setMemberAccess,
} from '@octadash/db'
import { APIError } from 'better-auth'
import type pg from 'pg'
import { emailInDomains, ssoProviderOf } from './sso'
import { groupsOfOrg } from './sso-groups'

/**
 * SCIM 2.0 (`/api/auth/scim/v2`): the company's directory creates people in
 * the organization, changes their groups and takes them out, with the
 * organization's token (packages/db/src/scim-tokens.ts).
 *
 * Better Auth's SCIM plugin speaks the protocol and keeps the people and
 * groups it receives. Octadash decides what they become: each SCIM person is
 * a member of the token's organization, with the role and limit their groups
 * give (the same rules as sign-in groups, sso-groups.ts), and a person the
 * directory turns off or deletes leaves the organization. Owners are never
 * changed or removed by the directory.
 *
 * Only addresses at the domains the organization proved for single sign-on
 * are accepted: those are the people it speaks for, and they sign in through
 * that provider.
 */

/** Everything the token may do: SCIM has no narrower use in Octadash. */
const SCOPES = [
  'scim.users.read',
  'scim.users.write',
  'scim.groups.read',
  'scim.groups.write',
] as const

/** The one role slug groups map to; what a group gives is read from the rules each time. */
const GROUP_ROLE = 'group'

/** The name SCIM changes carry in the audit log. */
const SCIM_ACTOR = 'SCIM'

const connectionOf = (orgId: string) => ({
  id: scimConnectionId(orgId),
  provisioningDomainId: orgId,
})

/** Renames the plugin's tables to auth_scim_* like the other auth tables. */
function prefixed<T extends { schema?: object }>(plugin: T): T {
  for (const [name, table] of Object.entries(plugin.schema ?? {})) {
    ;(table as { modelName?: string }).modelName =
      `auth_${name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`
  }
  return plugin
}

interface MemberRow {
  id: string
  role: string
}

export function scimPlugin(pool: pg.Pool) {
  const db = dbFromPool(pool)
  const audit = (
    orgId: string,
    action: 'scim_add_member' | 'scim_remove_member' | 'sso_group_role',
    target: { id: string; name: string },
    detail: Record<string, unknown>,
  ) =>
    recordAudit(db, {
      orgId,
      actorId: null,
      actorName: SCIM_ACTOR,
      via: 'api',
      action,
      targetId: target.id,
      targetName: target.name,
      detail,
    }).catch(() => undefined)

  return prefixed(
    scim({
      connections: [],
      authentication: {
        async verifyBearerToken({ token }) {
          const found = await findScimToken(db, token)
          if (!found) return null
          return { connection: connectionOf(found.orgId), credentialId: found.id, scopes: SCOPES }
        },
      },
      identity: {
        async resolveUser(input, { database }) {
          const email = input.resource.primaryEmail.toLowerCase()
          const provider = await ssoProviderOf(pool, input.provisioningDomainId)
          if (!provider?.verified || !emailInDomains(email, provider.domains)) {
            throw new APIError('BAD_REQUEST', {
              message:
                "The address is outside the domains this organization proved for single sign-on, so it can't be added by SCIM.",
            })
          }
          const existing = await database.findOne<{ id: string }>({
            model: 'user',
            where: [{ field: 'email', value: email }],
          })
          return existing
            ? { action: 'link', userId: existing.id, profile: 'preserve' }
            : { action: 'create' }
        },
      },
      projection: {
        roles: {
          map: () => [GROUP_ROLE],
          exists: ({ role }) => role === GROUP_ROLE,
        },
        async reconcileUser(input, { database }) {
          const orgId = input.provisioningDomainId
          const userId = input.userId
          const user = await database.findOne<{ email: string; name: string }>({
            model: 'user',
            where: [{ field: 'id', value: userId }],
          })
          const target = { id: userId, name: user?.name || user?.email || userId }
          const member = await database.findOne<MemberRow>({
            model: 'member',
            where: [
              { field: 'organizationId', value: orgId },
              { field: 'userId', value: userId },
            ],
          })
          if (member?.role.split(',').includes('owner')) return

          if (!input.active) {
            if (!member) return
            await database.delete({ model: 'member', where: [{ field: 'id', value: member.id }] })
            await setMemberAccess(db, orgId, userId, null)
            await db
              .deleteFrom('member_seen')
              .where('org_id', '=', orgId)
              .where('user_id', '=', userId)
              .execute()
            // Signed in nowhere else: their sessions end now, not when they expire.
            const others = await database.count({
              model: 'member',
              where: [{ field: 'userId', value: userId }],
            })
            if (others === 0) {
              await database.deleteMany({
                model: 'session',
                where: [{ field: 'userId', value: userId }],
              })
            }
            await audit(orgId, 'scim_remove_member', target, { role: member.role })
            return
          }

          const settings = await groupsOfOrg(pool, orgId)
          const groups = input.grants.flatMap((g) =>
            [g.source.displayName, g.source.externalId].filter((v): v is string => Boolean(v)),
          )
          const grant = grantFor(settings.rules, groups)
          const role = grant?.role ?? settings.defaultRole
          if (!member) {
            await database.create({
              model: 'member',
              data: { organizationId: orgId, userId, role, createdAt: new Date() },
            })
            await audit(orgId, 'scim_add_member', target, { role, groups })
          } else if (member.role !== role) {
            await database.update({
              model: 'member',
              where: [{ field: 'id', value: member.id }],
              update: { role },
            })
            await audit(orgId, 'sso_group_role', target, { from: member.role, role, groups })
          }
          await setMemberAccess(
            db,
            orgId,
            userId,
            role === 'admin' ? null : (grant?.access ?? null),
          )
        },
      },
      compatibility: { microsoftEntra: { acceptLegacyGroupSchema: true } },
    }),
  )
}
