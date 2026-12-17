import { createHash, randomBytes } from 'node:crypto'
import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'
import { isTimeZone } from './organization'

/**
 * On call: schedules (people taking turns, with overrides), escalation
 * policies (who is told when nobody takes an emergency) and each person's
 * calendar feed. The rotation math is pure and lives here too, so the panel,
 * the tools, the calendar and the worker all agree on who is on call.
 */

const DAY = 86_400_000

// ---------------------------------------------------------------------------
// Time in a zone

const formatters = new Map<string, Intl.DateTimeFormat>()

/** One formatter per zone: building them is the slow part of the rotation math. */
function formatterOf(timeZone: string) {
  let found = formatters.get(timeZone)
  if (!found) {
    found = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    formatters.set(timeZone, found)
  }
  return found
}

/** How far a zone is ahead of UTC at an instant, in milliseconds. */
function offsetAt(at: number, timeZone: string): number {
  const parts = formatterOf(timeZone).formatToParts(new Date(at))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const local = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
  return local - Math.floor(at / 1000) * 1000
}

/** The instant a local day and time ("2026-12-16", "09:00") happens in a zone, daylight saving included. */
export function zonedInstant(day: string, time: string, timeZone: string): Date {
  const guess = Date.parse(`${day}T${time}:00Z`)
  const first = guess - offsetAt(guess, timeZone)
  return new Date(guess - offsetAt(first, timeZone))
}

/** The local day ("2026-12-16") and minutes since midnight of an instant in a zone. */
export function localDayOf(at: Date, timeZone: string) {
  const offset = offsetAt(at.getTime(), timeZone)
  const local = new Date(at.getTime() + offset)
  return {
    day: local.toISOString().slice(0, 10),
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
  }
}

/** "2026-12-16" moved by whole days. */
function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY)

const minutesOf = (time: string) => {
  const [h, m] = time.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

// ---------------------------------------------------------------------------
// Rotation

/**
 * The hours a layer covers, in its own time zone: some days of the week
 * (1 Monday ... 7 Sunday), from one time to another. A window that ends at or
 * before its start runs past midnight into the next day ("18:00" to "09:00"),
 * and "00:00" to "00:00" is the whole day.
 */
export interface Hours {
  days: number[]
  from: string
  to: string
}

export interface Rotation {
  timeZone: string
  /** User ids in turn order, without people who left the organization. */
  members: string[]
  shiftDays: number
  /** The first turn's local day. */
  startsOn: string
  /** Local time of each handover, "HH:MM". */
  handoffTime: string
  /** Only these hours; missing or null: always. */
  hours?: Hours | null
  /**
   * More rotations over this one, in the order saved. Where a later layer
   * covers the moment (its hours, its turns started, someone in it), it wins:
   * business hours over nights, one team per region to follow the sun.
   */
  layers?: Layer[]
}

export interface Layer extends Omit<Rotation, 'layers'> {
  name: string
  hours: Hours | null
}

export interface Cover {
  userId: string
  startsAt: Date
  endsAt: Date
  /** The newest override wins where two overlap. */
  createdAt: Date
}

export interface Shift {
  userId: string
  from: Date
  to: Date
  /** Someone covering, instead of the turn. */
  override: boolean
}

type Turns = Omit<Rotation, 'layers'>

/** Which turn (0, 1, 2...) is running at an instant; negative before the first. */
function turnAt(rotation: Turns, at: Date): number {
  const { day, minutes } = localDayOf(at, rotation.timeZone)
  let days = daysBetween(rotation.startsOn, day)
  if (minutes < minutesOf(rotation.handoffTime)) days -= 1
  return Math.floor(days / rotation.shiftDays)
}

/** When turn `n` starts. */
function turnStart(rotation: Turns, n: number): Date {
  return zonedInstant(
    addDays(rotation.startsOn, n * rotation.shiftDays),
    rotation.handoffTime,
    rotation.timeZone,
  )
}

/** Whose turn it is at an instant in one layer, hours and overrides aside. Before the first turn, nobody. */
export function turnOwner(rotation: Turns, at: Date): string | null {
  const n = rotation.members.length
  if (n === 0) return null
  const turn = turnAt(rotation, at)
  if (turn < 0) return null
  return rotation.members[turn % n] ?? null
}

/** 1 Monday ... 7 Sunday, of a local day. */
const weekday = (day: string) => ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1

/** Whether an instant falls inside a layer's hours (always, without hours). */
export function inHours(layer: Turns, at: Date): boolean {
  const hours = layer.hours
  if (!hours) return true
  const { day, minutes } = localDayOf(at, layer.timeZone)
  const from = minutesOf(hours.from)
  const to = minutesOf(hours.to)
  if (from < to) return hours.days.includes(weekday(day)) && minutes >= from && minutes < to
  return (
    (hours.days.includes(weekday(day)) && minutes >= from) ||
    (hours.days.includes(weekday(addDays(day, -1))) && minutes < to)
  )
}

/** The base rotation and its layers, the one that wins first. */
const byPrecedence = (rotation: Rotation): Turns[] => [
  ...[...(rotation.layers ?? [])].reverse(),
  rotation,
]

const layered = (rotation: Rotation) =>
  Boolean(rotation.hours) || (rotation.layers?.length ?? 0) > 0

/** Who is on call at an instant, without bounds: the newest cover, else the top layer that has someone. */
function whoAt(
  rotation: Rotation,
  covers: Cover[],
  at: Date,
): { userId: string; override: boolean } | null {
  const cover = newestCover(covers, at)
  if (cover) return { userId: cover.userId, override: true }
  for (const layer of byPrecedence(rotation)) {
    if (!inHours(layer, at)) continue
    const userId = turnOwner(layer, at)
    if (userId) return { userId, override: false }
  }
  return null
}

const newestCover = (covers: Cover[], at: Date) =>
  covers
    .filter((c) => c.startsAt <= at && c.endsAt > at)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]

/** How far around an instant a layered schedule looks for where the shift starts and ends. */
const LOOK_MS = 29 * DAY

/**
 * Who is on call at an instant: the newest override covering it, else whose
 * turn it is in the top layer covering the moment. Null when nobody is (before
 * the first turn, outside every layer's hours).
 */
export function onCallAt(rotation: Rotation, covers: Cover[], at: Date): Shift | null {
  const cover = newestCover(covers, at)
  if (cover) return { userId: cover.userId, from: cover.startsAt, to: cover.endsAt, override: true }
  if (!layered(rotation)) {
    const userId = turnOwner(rotation, at)
    if (!userId) return null
    const turn = turnAt(rotation, at)
    return {
      userId,
      from: turnStart(rotation, turn),
      to: turnStart(rotation, turn + 1),
      override: false,
    }
  }
  if (!whoAt(rotation, covers, at)) return null
  const around = shiftsBetween(
    rotation,
    covers,
    new Date(at.getTime() - LOOK_MS),
    new Date(at.getTime() + LOOK_MS),
    5000,
  )
  return around.find((s) => s.from <= at && s.to > at) ?? null
}

/** The instants inside a stretch where a layer's hours open or close. */
function hourEdges(layer: Turns, from: Date, to: Date): number[] {
  const hours = layer.hours
  if (!hours) return []
  const edges: number[] = []
  const first = addDays(localDayOf(from, layer.timeZone).day, -1)
  const last = localDayOf(to, layer.timeZone).day
  for (let day = first; day <= last; day = addDays(day, 1)) {
    if (!hours.days.includes(weekday(day))) continue
    const overnight = minutesOf(hours.to) <= minutesOf(hours.from)
    for (const at of [
      zonedInstant(day, hours.from, layer.timeZone).getTime(),
      zonedInstant(overnight ? addDays(day, 1) : day, hours.to, layer.timeZone).getTime(),
    ]) {
      if (at > from.getTime() && at < to.getTime()) edges.push(at)
    }
  }
  return edges
}

/**
 * Who is on call over a stretch, in order, overrides cut in: what the
 * schedule page and the calendar show. Gaps (before the first turn, nobody in
 * the rotation, outside every layer's hours) are left out. At most `limit`
 * shifts.
 */
export function shiftsBetween(
  rotation: Rotation,
  covers: Cover[],
  from: Date,
  to: Date,
  limit = 500,
): Shift[] {
  const edges = new Set<number>([from.getTime(), to.getTime()])
  for (const layer of byPrecedence(rotation)) {
    if (layer.members.length > 0) {
      let turn = Math.max(0, turnAt(layer, from) + 1)
      for (let i = 0; i < limit; i++, turn++) {
        const start = turnStart(layer, turn).getTime()
        if (start >= to.getTime()) break
        edges.add(start)
      }
    }
    for (const edge of hourEdges(layer, from, to)) edges.add(edge)
  }
  for (const c of covers) {
    if (c.startsAt > from && c.startsAt < to) edges.add(c.startsAt.getTime())
    if (c.endsAt > from && c.endsAt < to) edges.add(c.endsAt.getTime())
  }
  const points = [...edges].sort((a, b) => a - b)
  const shifts: Shift[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const start = new Date(points[i] as number)
    const end = new Date(points[i + 1] as number)
    const who = whoAt(rotation, covers, start)
    if (!who) continue
    const last = shifts.at(-1)
    if (
      last &&
      last.userId === who.userId &&
      last.override === who.override &&
      +last.to === +start
    ) {
      last.to = end
    } else {
      shifts.push({ userId: who.userId, from: start, to: end, override: who.override })
    }
    if (shifts.length > limit) break
  }
  return shifts.slice(0, limit)
}

// ---------------------------------------------------------------------------
// Schedules

export interface ScheduleInput {
  name: string
  timeZone: string
  members: string[]
  shiftDays: number
  startsOn: string
  handoffTime: string
  /** The first layer's hours; null: always. */
  hours: Hours | null
  /** The layers over the first, in order. */
  layers: Layer[]
}

export interface Schedule extends Rotation {
  id: string
  name: string
  /** As saved, people who left included (the panel says they are skipped). */
  savedMembers: string[]
  hours: Hours | null
  /** Members without people who left; `savedMembers` keeps them. */
  layers: (Layer & { savedMembers: string[] })[]
}

/** Layers over the first: at most this many. */
export const MAX_LAYERS = 5

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** Hours as saved, cleaned; null when missing or not hours at all. */
export function parseHours(raw: unknown): Hours | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { days?: unknown; from?: unknown; to?: unknown }
  const days = Array.isArray(value.days)
    ? [...new Set(value.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
    : []
  const from = String(value.from ?? '')
  const to = String(value.to ?? '')
  if (days.length === 0 || !TIME.test(from) || !TIME.test(to)) return null
  return { days: days.sort((a, b) => a - b), from, to }
}

/** Layers as saved, cleaned: one that is not a layer is left out. */
export function parseLayers(raw: unknown): Layer[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, MAX_LAYERS).flatMap((item) => {
    const value = (item ?? {}) as Record<string, unknown>
    const shiftDays = Math.round(Number(value.shiftDays))
    const layer: Layer = {
      name: String(value.name ?? '').slice(0, 40),
      timeZone: String(value.timeZone ?? ''),
      members: Array.isArray(value.members) ? value.members.map(String) : [],
      shiftDays,
      startsOn: String(value.startsOn ?? ''),
      handoffTime: String(value.handoffTime ?? ''),
      hours: parseHours(value.hours),
    }
    return isTimeZone(layer.timeZone) &&
      Number.isInteger(shiftDays) &&
      shiftDays >= 1 &&
      shiftDays <= 28 &&
      DAY_RE.test(layer.startsOn) &&
      TIME.test(layer.handoffTime)
      ? [layer]
      : []
  })
}

/** The people still in the organization, by user id. */
export async function orgMemberIds(db: Db, orgId: string): Promise<Set<string>> {
  const rows = await db
    .selectFrom('auth_member')
    .select('userId')
    .where('organizationId', '=', orgId)
    .execute()
  return new Set(rows.map((r) => String(r.userId)))
}

export async function listSchedules(db: Db, orgId: string): Promise<Schedule[]> {
  const [rows, members] = await Promise.all([
    db
      .selectFrom('oncall_schedule')
      .selectAll()
      .where('org_id', '=', orgId)
      .orderBy('name')
      .execute(),
    orgMemberIds(db, orgId),
  ])
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    timeZone: r.time_zone,
    savedMembers: r.members,
    members: r.members.filter((m) => members.has(m)),
    shiftDays: r.shift_days,
    startsOn: r.starts_on,
    handoffTime: r.handoff_time,
    hours: parseHours(r.hours),
    layers: parseLayers(r.layers).map((layer) => ({
      ...layer,
      savedMembers: layer.members,
      members: layer.members.filter((m) => members.has(m)),
    })),
  }))
}

/** Creates a schedule (no id) or changes one of the organization's. Returns its id, or null. */
export async function saveSchedule(
  db: Db,
  orgId: string,
  id: string | null,
  input: ScheduleInput,
): Promise<string | null> {
  const values = {
    name: input.name,
    time_zone: input.timeZone,
    members: input.members,
    shift_days: input.shiftDays,
    starts_on: input.startsOn,
    handoff_time: input.handoffTime,
    hours: input.hours ? JSON.stringify(input.hours) : null,
    layers: JSON.stringify(input.layers.slice(0, MAX_LAYERS)),
  }
  if (id) {
    const row = await db
      .updateTable('oncall_schedule')
      .set({ ...values, updated_at: new Date() })
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst()
    return row?.id ?? null
  }
  const newId = uuidv7()
  await db
    .insertInto('oncall_schedule')
    .values({ id: newId, org_id: orgId, ...values })
    .execute()
  return newId
}

/**
 * Deletes a schedule and its overrides. Policy steps that named it lose it
 * (a step left with nobody is skipped).
 */
export async function deleteSchedule(db: Db, orgId: string, id: string): Promise<boolean> {
  const row = await db
    .deleteFrom('oncall_schedule')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

export interface Override {
  id: string
  scheduleId: string
  userId: string
  startsAt: Date
  endsAt: Date
  note: string | null
  createdBy: string | null
  createdAt: Date
}

/**
 * Overrides of the organization's schedules that end after `since`, soonest
 * first. One for a person who left the organization no longer counts.
 */
export async function listOverrides(db: Db, orgId: string, since: Date): Promise<Override[]> {
  const rows = await db
    .selectFrom('oncall_override')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('ends_at', '>', since)
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom('auth_member')
          .select('auth_member.id')
          .where(sql<boolean>`auth_member."userId"::text = oncall_override.user_id`)
          .where(sql<boolean>`auth_member."organizationId"::text = oncall_override.org_id::text`),
      ),
    )
    .orderBy('starts_at')
    .execute()
  return rows.map((r) => ({
    id: r.id,
    scheduleId: r.schedule_id,
    userId: r.user_id,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    note: r.note,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

export async function addOverride(
  db: Db,
  orgId: string,
  input: {
    scheduleId: string
    userId: string
    startsAt: Date
    endsAt: Date
    note: string | null
    createdBy: string | null
  },
): Promise<string | null> {
  const schedule = await db
    .selectFrom('oncall_schedule')
    .select('id')
    .where('org_id', '=', orgId)
    .where('id', '=', input.scheduleId)
    .executeTakeFirst()
  if (!schedule) return null
  const id = uuidv7()
  await db
    .insertInto('oncall_override')
    .values({
      id,
      org_id: orgId,
      schedule_id: input.scheduleId,
      user_id: input.userId,
      starts_at: input.startsAt,
      ends_at: input.endsAt,
      note: input.note,
      created_by: input.createdBy,
    })
    .execute()
  return id
}

export async function deleteOverride(db: Db, orgId: string, id: string): Promise<boolean> {
  const row = await db
    .deleteFrom('oncall_override')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

/** The overrides of one schedule, as covers for the rotation math. */
export const coversOf = (overrides: Override[], scheduleId: string): Cover[] =>
  overrides
    .filter((o) => o.scheduleId === scheduleId)
    .map((o) => ({
      userId: o.userId,
      startsAt: o.startsAt,
      endsAt: o.endsAt,
      createdAt: o.createdAt,
    }))

/** Who is on call now in each schedule of the organization, by schedule id. */
export async function onCallNow(db: Db, orgId: string, at: Date) {
  const [schedules, overrides] = await Promise.all([
    listSchedules(db, orgId),
    listOverrides(db, orgId, at),
  ])
  return new Map(schedules.map((s) => [s.id, onCallAt(s, coversOf(overrides, s.id), at)] as const))
}

// ---------------------------------------------------------------------------
// Escalation policies

/** Who a step tells: whoever is on call in a schedule, a chosen person, or a channel. */
export type Target =
  { kind: 'oncall'; id: string } | { kind: 'person'; id: string } | { kind: 'channel'; id: string }

export interface Step {
  targets: Target[]
  /** Minutes to wait, after this step, before the next one (or the next round). */
  minutes: number
}

export const STEP_MINUTES = { min: 1, max: 1440 } as const
export const MAX_STEPS = 10
export const MAX_REPEAT = 9

/** Steps as saved, cleaned: unknown targets and empty steps out, minutes clamped. */
export function parseEscalationSteps(raw: unknown): Step[] {
  if (!Array.isArray(raw)) return []
  const steps: Step[] = []
  for (const item of raw.slice(0, MAX_STEPS)) {
    const value = item as { targets?: unknown; minutes?: unknown }
    const targets = Array.isArray(value.targets)
      ? (value.targets as { kind?: unknown; id?: unknown }[]).flatMap((t) =>
          (t.kind === 'oncall' || t.kind === 'person' || t.kind === 'channel') &&
          typeof t.id === 'string' &&
          t.id
            ? [{ kind: t.kind, id: t.id } as Target]
            : [],
        )
      : []
    const minutes = Math.round(Number(value.minutes))
    steps.push({
      targets,
      minutes: Number.isFinite(minutes)
        ? Math.min(STEP_MINUTES.max, Math.max(STEP_MINUTES.min, minutes))
        : 10,
    })
  }
  return steps
}

export interface PolicyInput {
  name: string
  projectIds: string[]
  groupIds: string[]
  steps: Step[]
  repeat: number
  enabled: boolean
}

export interface Policy extends PolicyInput {
  id: string
  createdAt: Date
}

export async function listPolicies(db: Db, orgId: string): Promise<Policy[]> {
  const rows = await db
    .selectFrom('escalation_policy')
    .selectAll()
    .where('org_id', '=', orgId)
    .orderBy('created_at')
    .execute()
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    projectIds: r.project_ids,
    groupIds: r.group_ids,
    steps: parseEscalationSteps(r.steps),
    repeat: r.repeat,
    enabled: r.enabled,
    createdAt: r.created_at,
  }))
}

/** Keeps only products and groups of the organization, so a policy never reaches another tenant. */
async function ownScope(db: Db, orgId: string, projectIds: string[], groupIds: string[]) {
  const [projects, groups] = await Promise.all([
    projectIds.length
      ? db
          .selectFrom('project')
          .select('id')
          .where('org_id', '=', orgId)
          .where('id', 'in', projectIds)
          .execute()
      : [],
    groupIds.length
      ? db
          .selectFrom('product_group')
          .select('id')
          .where('org_id', '=', orgId)
          .where('id', 'in', groupIds)
          .execute()
      : [],
  ])
  return { projectIds: projects.map((p) => p.id), groupIds: groups.map((g) => g.id) }
}

export async function savePolicy(
  db: Db,
  orgId: string,
  id: string | null,
  input: PolicyInput,
): Promise<string | null> {
  const scope = await ownScope(db, orgId, input.projectIds, input.groupIds)
  const values = {
    name: input.name,
    project_ids: scope.projectIds,
    group_ids: scope.groupIds,
    steps: JSON.stringify(parseEscalationSteps(input.steps)),
    repeat: Math.min(MAX_REPEAT, Math.max(0, Math.round(input.repeat))),
    enabled: input.enabled,
  }
  if (id) {
    const row = await db
      .updateTable('escalation_policy')
      .set({ ...values, updated_at: new Date() })
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst()
    return row?.id ?? null
  }
  const newId = uuidv7()
  await db
    .insertInto('escalation_policy')
    .values({ id: newId, org_id: orgId, ...values })
    .execute()
  return newId
}

/** Deletes a policy; emergencies it was escalating stop escalating. */
export async function deletePolicy(db: Db, orgId: string, id: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await trx
      .updateTable('incident')
      .set({ escalate_at: null })
      .where('org_id', '=', orgId)
      .where('escalation_policy_id', '=', id)
      .execute()
    const row = await trx
      .deleteFrom('escalation_policy')
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst()
    return Boolean(row)
  })
}

/**
 * The policy for a product: one that names it, else one that names a group it
 * is in, else one for every product (no products, no groups). The oldest wins
 * a tie. Off policies and policies without a step that tells anyone never
 * match.
 */
export function policyFor(
  policies: Policy[],
  projectId: string,
  groupsOfProject: string[],
): Policy | null {
  const live = policies.filter((p) => p.enabled && p.steps.some((s) => s.targets.length > 0))
  return (
    live.find((p) => p.projectIds.includes(projectId)) ??
    live.find((p) => p.groupIds.some((g) => groupsOfProject.includes(g))) ??
    live.find((p) => p.projectIds.length === 0 && p.groupIds.length === 0) ??
    null
  )
}

/** The groups each product is in, by product id. */
export async function groupsByProject(db: Db, orgIds: string[]) {
  if (orgIds.length === 0) return new Map<string, string[]>()
  const rows = await db
    .selectFrom('product_group_member')
    .innerJoin('product_group', 'product_group.id', 'product_group_member.group_id')
    .select(['product_group_member.project_id', 'product_group_member.group_id'])
    .where('product_group.org_id', 'in', orgIds)
    .execute()
  const map = new Map<string, string[]>()
  for (const r of rows) map.set(r.project_id, [...(map.get(r.project_id) ?? []), r.group_id])
  return map
}

// ---------------------------------------------------------------------------
// Escalation state on incidents

/**
 * Starts escalation on emergencies whose opening was just told: the first step
 * runs on the next pass. Signals, notices and incidents grouped under another
 * never escalate, and neither does one already taken.
 */
export async function startEscalation(
  trx: Db,
  incidents: {
    id: string
    org_id: string
    project_id: string
    level: string
    parent_id: string | null
    kind: string
  }[],
  notices: readonly string[],
  at: Date,
): Promise<number> {
  const due = incidents.filter(
    (i) => i.level === 'emergency' && i.parent_id === null && !notices.includes(i.kind),
  )
  if (due.length === 0) return 0
  const orgIds = [...new Set(due.map((i) => i.org_id))]
  const byOrg = new Map<string, Policy[]>()
  for (const orgId of orgIds) byOrg.set(orgId, await listPolicies(trx, orgId))
  if ([...byOrg.values()].every((p) => p.length === 0)) return 0
  const groups = await groupsByProject(trx, orgIds)
  let started = 0
  for (const incident of due) {
    const policy = policyFor(
      byOrg.get(incident.org_id) ?? [],
      incident.project_id,
      groups.get(incident.project_id) ?? [],
    )
    if (!policy) continue
    await trx
      .updateTable('incident')
      .set({
        escalation_policy_id: policy.id,
        escalation_step: 0,
        escalation_round: 0,
        escalate_at: at,
      })
      .where('id', '=', incident.id)
      .where('acknowledged_at', 'is', null)
      .where('resolved_at', 'is', null)
      .execute()
    started++
  }
  return started
}

/** Emergencies whose next escalation step is due, locked so two workers never run the same one. */
export function claimDueEscalations(trx: Db, now: Date) {
  return trx
    .selectFrom('incident')
    .innerJoin('project', 'project.id', 'incident.project_id')
    .select([
      'incident.id',
      'incident.org_id',
      'incident.kind',
      'incident.level',
      'incident.data',
      'incident.channel_ids',
      'incident.started_at',
      'incident.resolved_at',
      'incident.notified_open_at',
      'incident.parent_id',
      'incident.escalation_policy_id',
      'incident.escalation_step',
      'incident.escalation_round',
      'project.id as project_id',
      'project.name as project_name',
      'project.slug as project_slug',
    ])
    .where('incident.escalate_at', 'is not', null)
    .where('incident.escalate_at', '<=', now)
    .where('incident.resolved_at', 'is', null)
    .where('incident.acknowledged_at', 'is', null)
    .orderBy('incident.started_at')
    .forUpdate('incident')
    .skipLocked()
    .execute()
}

export type DueEscalation = Awaited<ReturnType<typeof claimDueEscalations>>[number]

/**
 * Where an escalation goes after a step ran: the next step, the next round, or,
 * after the last step's wait, one past the last step, which says the policy
 * ran out with nobody on it. Null when there is nothing left to do.
 */
export function nextStep(
  policy: Pick<Policy, 'steps' | 'repeat'>,
  step: number,
  round: number,
  at: Date,
): { step: number; round: number; at: Date } | null {
  const current = policy.steps[step]
  if (!current) return null
  const when = new Date(at.getTime() + current.minutes * 60_000)
  if (step + 1 < policy.steps.length) return { step: step + 1, round, at: when }
  if (round < policy.repeat) return { step: 0, round: round + 1, at: when }
  return { step: policy.steps.length, round, at: when }
}

export async function setEscalation(
  trx: Db,
  id: string,
  next: { step: number; round: number; at: Date } | null,
) {
  await trx
    .updateTable('incident')
    .set(
      next
        ? { escalation_step: next.step, escalation_round: next.round, escalate_at: next.at }
        : { escalate_at: null },
    )
    .where('id', '=', id)
    .execute()
}

/** The people of organizations, for telling them: name and email by user id. */
export async function peopleOf(db: Db, orgIds: string[]) {
  if (orgIds.length === 0)
    return new Map<string, { name: string; email: string; orgIds: string[] }>()
  const rows = await db
    .selectFrom('auth_member')
    .innerJoin('auth_user', 'auth_user.id', 'auth_member.userId')
    .select([
      'auth_member.organizationId as org_id',
      'auth_user.id',
      'auth_user.name',
      'auth_user.email',
    ])
    .where('auth_member.organizationId', 'in', orgIds)
    .execute()
  const people = new Map<string, { name: string; email: string; orgIds: string[] }>()
  for (const r of rows) {
    const id = String(r.id)
    const found = people.get(id)
    if (found) found.orgIds.push(String(r.org_id))
    else people.set(id, { name: r.name, email: r.email, orgIds: [String(r.org_id)] })
  }
  return people
}

// ---------------------------------------------------------------------------
// Calendar feeds

export function hashFeedToken(token: string) {
  return createHash('sha256').update(`octadash:calendar:${token}`).digest('hex')
}

/** A new private calendar link for a person; the old one stops working. Returns the token, shown once. */
export async function rotateCalendarFeed(db: Db, orgId: string, userId: string): Promise<string> {
  const token = `ocal_${randomBytes(24).toString('base64url')}`
  await db
    .insertInto('calendar_feed')
    .values({ id: uuidv7(), org_id: orgId, user_id: userId, token_hash: hashFeedToken(token) })
    .onConflict((oc) =>
      oc.columns(['org_id', 'user_id']).doUpdateSet({
        token_hash: hashFeedToken(token),
        last_used_at: null,
      }),
    )
    .execute()
  return token
}

export async function hasCalendarFeed(db: Db, orgId: string, userId: string) {
  const row = await db
    .selectFrom('calendar_feed')
    .select(['created_at', 'last_used_at'])
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .executeTakeFirst()
  return row ?? null
}

export async function stopCalendarFeed(db: Db, orgId: string, userId: string) {
  await db
    .deleteFrom('calendar_feed')
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .execute()
}

/** Whose feed a token opens, while that person is still in the organization. */
export async function findCalendarFeed(db: Db, token: string) {
  if (!token.startsWith('ocal_')) return null
  const row = await db
    .selectFrom('calendar_feed')
    .innerJoin('auth_member', (join) =>
      join
        .on(sql`auth_member."userId"::text`, '=', sql`calendar_feed.user_id`)
        .on(sql`auth_member."organizationId"::text`, '=', sql`calendar_feed.org_id::text`),
    )
    .select(['calendar_feed.id', 'calendar_feed.org_id', 'calendar_feed.user_id'])
    .where('calendar_feed.token_hash', '=', hashFeedToken(token))
    .executeTakeFirst()
  if (!row) return null
  await db
    .updateTable('calendar_feed')
    .set({ last_used_at: new Date() })
    .where('id', '=', row.id)
    .execute()
  return { orgId: row.org_id, userId: row.user_id }
}
