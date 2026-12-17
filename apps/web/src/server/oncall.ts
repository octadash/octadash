import {
  coversOf,
  type Hours,
  listChannels,
  listGroups,
  listMembers,
  listOverrides,
  listPolicies,
  listProjects,
  listSchedules,
  onCallAt,
  orgMemberIds,
  type Policy,
  type Schedule,
  type Shift,
  shiftsBetween,
  zonedInstant,
} from '@octadash/db'
import { services } from './context'

const DAY = 86_400_000
/** How far ahead the page and the tools list turns. */
export const AHEAD_DAYS = 28

export interface ScheduleView {
  id: string
  name: string
  timeZone: string
  shiftDays: number
  startsOn: string
  handoffTime: string
  /** The schedule's own rotation covers only these hours; null: always. */
  hours: Hours | null
  /** In turn order; `left` for people no longer in the organization (skipped). */
  members: { id: string; name: string; left: boolean }[]
  /** The layers over the schedule's own rotation, in order: a later one wins where it covers. */
  layers: {
    name: string
    timeZone: string
    shiftDays: number
    startsOn: string
    handoffTime: string
    hours: Hours | null
    members: { id: string; name: string; left: boolean }[]
  }[]
  now: (Shift & { name: string }) | null
  /**
   * Why nobody is on call now: the first turn is still to come, everyone in
   * the rotation left, or the moment is outside every layer's hours.
   */
  nobody: 'notStarted' | 'nobodyInRotation' | 'outsideHours' | null
  /** The next turns and overrides, from now. */
  upcoming: (Shift & { name: string })[]
  overrides: {
    id: string
    userId: string
    name: string
    startsAt: Date
    endsAt: Date
    note: string | null
    createdBy: string | null
  }[]
}

export interface PolicyView extends Policy {
  /** Names of what it covers, for reading; empty for every product. */
  covers: { products: string[]; groups: string[] }
  /** Each step's targets, by name. */
  stepNames: { kind: 'oncall' | 'person' | 'channel'; id: string; name: string }[][]
}

/** Why a schedule has nobody on call at an instant. */
function nobodyWhy(schedule: Schedule, at: Date): ScheduleView['nobody'] {
  const rotations = [schedule, ...schedule.layers]
  if (rotations.every((r) => r.members.length === 0)) return 'nobodyInRotation'
  const started = rotations.some(
    (r) => r.members.length > 0 && zonedInstant(r.startsOn, r.handoffTime, r.timeZone) <= at,
  )
  return started ? 'outsideHours' : 'notStarted'
}

/**
 * Everything the On call page and the tools show: each schedule with who is on
 * call now and next, the overrides to come, and the escalation policies with
 * names instead of ids. Ids of things since deleted read as "?".
 */
export async function loadOnCall(orgId: string, now = new Date()) {
  const { db } = services()
  const [schedules, overrides, policies, members, channels, products, groups, inOrg] =
    await Promise.all([
      listSchedules(db, orgId),
      listOverrides(db, orgId, now),
      listPolicies(db, orgId),
      listMembers(db, orgId),
      listChannels(db, orgId),
      listProjects(db, orgId),
      listGroups(db, orgId),
      orgMemberIds(db, orgId),
    ])
  const nameOf = (userId: string) => members.find((m) => m.userId === userId)?.name ?? '?'
  const named = (shift: Shift) => ({ ...shift, name: nameOf(shift.userId) })
  const until = new Date(now.getTime() + AHEAD_DAYS * DAY)

  const scheduleViews: ScheduleView[] = schedules.map((s) => {
    const covers = coversOf(overrides, s.id)
    const current = onCallAt(s, covers, now)
    return {
      id: s.id,
      name: s.name,
      timeZone: s.timeZone,
      shiftDays: s.shiftDays,
      startsOn: s.startsOn,
      handoffTime: s.handoffTime,
      hours: s.hours,
      members: s.savedMembers.map((id) => ({ id, name: nameOf(id), left: !inOrg.has(id) })),
      layers: s.layers.map((layer) => ({
        name: layer.name,
        timeZone: layer.timeZone,
        shiftDays: layer.shiftDays,
        startsOn: layer.startsOn,
        handoffTime: layer.handoffTime,
        hours: layer.hours,
        members: layer.savedMembers.map((id) => ({
          id,
          name: nameOf(id),
          left: !inOrg.has(id),
        })),
      })),
      now: current ? named(current) : null,
      nobody: current ? null : nobodyWhy(s, now),
      upcoming: shiftsBetween(s, covers, now, until, 12)
        .slice(current ? 1 : 0)
        .map(named),
      overrides: overrides
        .filter((o) => o.scheduleId === s.id)
        .map((o) => ({
          id: o.id,
          userId: o.userId,
          name: nameOf(o.userId),
          startsAt: o.startsAt,
          endsAt: o.endsAt,
          note: o.note,
          createdBy: o.createdBy,
        })),
    }
  })

  const targetName = (kind: 'oncall' | 'person' | 'channel', id: string) =>
    kind === 'oncall'
      ? (schedules.find((s) => s.id === id)?.name ?? '?')
      : kind === 'person'
        ? nameOf(id)
        : (channels.find((c) => c.id === id)?.name ?? '?')

  const policyViews: PolicyView[] = policies.map((p) => ({
    ...p,
    covers: {
      products: p.projectIds.map((id) => products.find((x) => x.id === id)?.name ?? '?'),
      groups: p.groupIds.map((id) => groups.find((x) => x.id === id)?.name ?? '?'),
    },
    stepNames: p.steps.map((step) =>
      step.targets.map((t) => ({ kind: t.kind, id: t.id, name: targetName(t.kind, t.id) })),
    ),
  }))

  return {
    schedules: scheduleViews,
    policies: policyViews,
    members: members.map((m) => ({ id: m.userId, name: m.name, email: m.email })),
    channels: channels.map((c) => ({ id: c.id, name: c.name, enabled: c.enabled })),
    products: products.map((p) => ({ id: p.id, name: p.name, slug: p.slug })),
    groups: groups.map((g) => ({ id: g.id, name: g.name, slug: g.slug })),
    hasEmailChannel: channels.some(
      (c) => c.enabled && (c.integration === 'smtp' || c.integration === 'resend'),
    ),
  }
}

export type OnCall = Awaited<ReturnType<typeof loadOnCall>>
