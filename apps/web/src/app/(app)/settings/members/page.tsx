import {
  ACCESS_AREAS,
  type Access,
  listChannels,
  listGroups,
  listInvitationAccess,
  listMemberAccess,
  listMembers,
  listPendingInvitations,
  listProjects,
} from '@octadash/db'
import { getLocale, getTranslations } from 'next-intl/server'
import { cancelInvitationAction } from '@/actions/invitations'
import { CopyButton } from '@/components/copy-button'
import { InviteDialog } from '@/components/invite-dialog'
import { MembersTable, type Role } from '@/components/members-table'
import { SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { services } from '@/server/context'
import { inviteChannelOf } from '@/server/invitations'
import { canManage, isOwner, requireOrg, sees } from '@/server/session'
import { type SignInStrength, signInStrength } from '@/server/two-step'

function roleOf(role: string | null): Role {
  if (role && isOwner(role)) return 'owner'
  const roles = role?.split(',').map((r) => r.trim()) ?? []
  if (roles.includes('admin')) return 'admin'
  if (roles.includes('member')) return 'member'
  if (roles.includes('viewer')) return 'viewer'
  return 'member'
}

/**
 * "All products", or the names of the groups and products someone is limited
 * to, then " · " and the areas they open when limited to some areas.
 */
function seesText(
  role: Role,
  access: Access | undefined,
  names: Map<string, string>,
  areaNames: Record<string, string>,
  all: string,
  none: string,
  /** For someone who doesn't see every product: what stands for the ones they don't see. */
  hidden: string | null,
) {
  if (role === 'owner' || role === 'admin' || !access) return all
  const ids = [...access.groupIds, ...access.projectIds]
  const shown = ids.map((id) => names.get(id)).filter((name): name is string => !!name)
  if (hidden && shown.length < ids.length) shown.push(hidden)
  const products = access.allProducts ? all : shown.length > 0 ? shown.join(', ') : none
  if (!access.areas) return products
  return `${products} · ${access.areas.map((a) => areaNames[a] ?? a).join(', ')}`
}

/** A saved limit as the form's starting choice. */
function choiceOf(access: Access | undefined) {
  if (!access) return { projectIds: null, groupIds: [], areas: null }
  return {
    projectIds: access.allProducts ? null : access.projectIds,
    groupIds: access.allProducts ? [] : access.groupIds,
    areas: access.areas ?? null,
  }
}

/** "Now", "2 hr. ago", "yesterday", "12 days ago". */
function since(locale: string, at: Date, now: Date, nowText: string) {
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000)
  // "Last seen" is written at most every 5 minutes.
  if (minutes < 5) return nowText
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' })
  if (minutes < 60) return rtf.format(-minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return rtf.format(-hours, 'hour')
  return rtf.format(-Math.floor(hours / 24), 'day')
}

/**
 * Settings › Members: who can open the organization, their roles and when
 * they last did, and the invitations still open.
 */
export default async function MembersPage() {
  const { org, user, access } = await requireOrg()
  const { db, env } = services()
  const [
    members,
    invitations,
    channels,
    t,
    common,
    locale,
    projects,
    groups,
    limits,
    invitationLimits,
    tRoot,
  ] = await Promise.all([
    listMembers(db, org.id),
    listPendingInvitations(db, org.id),
    listChannels(db, org.id),
    getTranslations('members'),
    getTranslations('common'),
    getLocale(),
    listProjects(db, org.id),
    listGroups(db, org.id),
    listMemberAccess(db, org.id),
    listInvitationAccess(db, org.id),
    getTranslations(),
  ])
  const manager = canManage(org.role)
  const strength = await signInStrength(members.map((m) => m.userId))
  const twoStepText = (s: SignInStrength | undefined) =>
    !s
      ? t('twoStepOff')
      : s.passkey && s.twoFactor
        ? t('twoStepBoth')
        : s.passkey
          ? t('twoStepPasskey')
          : s.twoFactor
            ? t('twoStepApp')
            : s.socialOnly
              ? t('twoStepSocial')
              : t('twoStepOff')
  // Someone limited to some products reads only the names of those: never the
  // other products or groups, nor anyone's limits (only managers edit them).
  const shownProjects = projects.filter((p) => sees(access, p.id))
  const shownGroups = groups.filter(
    (g) => access === null || g.project_ids.some((id) => access.includes(id)),
  )
  const names = new Map([
    ...shownProjects.map((p) => [p.id, p.name] as const),
    ...shownGroups.map((g) => [g.id, g.name] as const),
  ])
  const choices = manager
    ? {
        products: projects.map((p) => ({ id: p.id, name: p.name })),
        groups: groups.map((g) => ({ id: g.id, name: g.name, count: g.project_ids.length })),
      }
    : { products: [], groups: [] }
  const areaNames = Object.fromEntries(
    ACCESS_AREAS.map((a) => [
      a,
      a === 'security' ? tRoot('security.title') : tRoot(`areas.${a}.name`),
    ]),
  )
  const accessLabels = {
    areasLegend: t('access.areasLegend'),
    areasAll: t('access.areasAll'),
    areasSome: t('access.areasSome'),
    areaNames,
    legend: t('access.legend'),
    all: t('access.all'),
    some: t('access.some'),
    groups: t('access.groups'),
    products: t('access.products'),
    groupCount: { one: t('access.groupCountOne'), other: t('access.groupCountOther') },
    none: t('access.none'),
  }
  const now = new Date()
  const roles = {
    owner: t('roleOwner'),
    admin: t('roleAdmin'),
    member: t('roleMember'),
    viewer: t('roleViewer'),
  }
  const mailer = inviteChannelOf(channels)
  const days = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <SettingsHeader
        title={t('title')}
        intro={t('intro', { org: org.name })}
        action={
          manager && (
            <InviteDialog
              {...choices}
              labels={{
                trigger: t('invite'),
                title: t('inviteTitle', { org: org.name }),
                intro: mailer
                  ? t('inviteIntroEmail', { channel: mailer.name })
                  : t('inviteIntroLink'),
                email: t('email'),
                role: t('role'),
                roleHint: t('inviteRoleHint'),
                admin: roles.admin,
                member: roles.member,
                viewer: roles.viewer,
                access: accessLabels,
                send: t('sendInvite'),
                close: common('close'),
              }}
            />
          )
        }
      />

      <MembersTable
        members={members.map((m) => ({
          id: m.id,
          name: m.name,
          email: m.email,
          role: roleOf(m.role),
          sees: seesText(
            roleOf(m.role),
            limits.get(m.userId),
            names,
            areaNames,
            t('access.everyProduct'),
            t('access.nothing'),
            access === null ? null : t('access.others'),
          ),
          access: manager
            ? choiceOf(limits.get(m.userId))
            : { projectIds: null, groupIds: [], areas: null },
          twoStep: twoStepText(strength.get(m.userId)),
          canReset:
            isOwner(org.role) &&
            m.userId !== user.id &&
            !!(strength.get(m.userId)?.twoFactor || strength.get(m.userId)?.passkey),
          you: m.userId === user.id,
          seen:
            m.userId === user.id
              ? t('now')
              : m.seenAt
                ? since(locale, m.seenAt, now, t('now'))
                : t('never'),
        }))}
        canEdit={manager}
        {...choices}
        canTouchOwners={isOwner(org.role)}
        labels={{
          search: t('search'),
          count: { one: t('countOne'), other: t('countOther') },
          name: t('name'),
          email: t('email'),
          role: t('role'),
          roleInfo: {
            label: t('rolesInfoLabel'),
            title: t('rolesTitle'),
            owner: t('roleInfo.owner'),
            admin: t('roleInfo.admin'),
            member: t('roleInfo.member'),
            viewer: t('roleInfo.viewer'),
          },
          products: t('access.column'),
          twoStep: t('twoStepColumn'),
          resetTwoStep: t('resetTwoStep'),
          resetTitle: t('resetTwoStepTitle', { name: '{name}' }),
          resetBody: t('resetTwoStepBody'),
          editAccess: t('access.edit'),
          accessTitle: t('access.title', { name: '{name}' }),
          accessIntro: t('access.intro'),
          access: accessLabels,
          save: common('save'),
          lastSeen: t('lastSeen'),
          you: t('you'),
          roles,
          actions: t('actions'),
          remove: t('remove', { org: org.name }),
          removeTitle: t('removeTitle', { org: org.name, name: '{name}' }),
          removeBody: t('removeBody'),
          cancel: common('cancel'),
          nobody: t('nobody'),
        }}
      />

      {manager && invitations.length > 0 && (
        <section
          aria-labelledby="pending-title"
          className="overflow-hidden rounded-xl border border-border bg-card"
        >
          <h2 id="pending-title" className="border-b border-border px-4 py-3 text-sm font-semibold">
            {t('pending')}{' '}
            <span className="font-normal text-muted-foreground">· {invitations.length}</span>
          </h2>
          <ul className="divide-y divide-border">
            {invitations.map((inv) => {
              const left = Math.max(
                1,
                Math.ceil((inv.expiresAt.getTime() - now.getTime()) / 86_400_000),
              )
              const expires = t('expiresIn', { when: days.format(left, 'day') })
              const status = inv.emailSentAt
                ? t('emailSent')
                : inv.emailError
                  ? t('emailFailed', { error: inv.emailError })
                  : t('emailNotSent')
              return (
                <li key={inv.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <span className="font-medium">{inv.email}</span>
                  <Badge variant="secondary">{roles[roleOf(inv.role)]}</Badge>
                  <span className="text-sm text-muted-foreground">
                    {seesText(
                      roleOf(inv.role),
                      invitationLimits.get(inv.id),
                      names,
                      areaNames,
                      t('access.everyProduct'),
                      t('access.nothing'),
                      access === null ? null : t('access.others'),
                    )}
                  </span>
                  <span
                    className={
                      inv.emailError && !inv.emailSentAt
                        ? 'text-sm text-error'
                        : 'text-sm text-muted-foreground'
                    }
                  >
                    {status} · {expires}
                  </span>
                  <span className="ml-auto flex items-center gap-2">
                    <CopyButton
                      value={`${env.OCTADASH_URL}/invite/${inv.id}`}
                      label={t('copyLink')}
                      copiedLabel={common('copied')}
                      name={inv.email}
                    />
                    <form action={cancelInvitationAction}>
                      <input type="hidden" name="invitationId" value={inv.id} />
                      <Button
                        type="submit"
                        variant="ghost"
                        size="sm"
                        aria-label={`${t('cancelInvite')}, ${inv.email}`}
                      >
                        {t('cancelInvite')}
                      </Button>
                    </form>
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}
