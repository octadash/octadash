import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import type { MaintenanceRepeat } from './schema'

/**
 * Maintenance windows: a planned time when emergencies do not open for what
 * they cover (see `openIncident`). A window covers whole products (every
 * monitor, a monitor added later too, and the product's other emergencies:
 * errors, logs, key events) or single monitors (only their down emergency).
 * Checks keep running and are kept; status pages show the covered monitors as
 * under maintenance, and their bars leave the window out.
 */

export interface MaintenanceTarget {
  projectId: string
  /** Null: the whole product. */
  monitorId: string | null
}

export interface MaintenanceInput {
  title: string
  /** Shown on the status pages; null shows only the title. */
  body: string | null
  startsAt: Date
  endsAt: Date
  targets: MaintenanceTarget[]
  /** Every day or week at the same wall-clock time in `timeZone`; null: once. */
  repeat?: MaintenanceRepeat | null
  /** No occurrence starts after this. */
  repeatUntil?: Date | null
  /** The organization's time zone, which keeps 02:00 at 02:00 across clock changes. */
  timeZone?: string
}

export const MAINTENANCE_REPEATS: MaintenanceRepeat[] = ['daily', 'weekly']
const REPEAT_DAYS: Record<MaintenanceRepeat, number> = { daily: 1, weekly: 7 }
const DAY_MS = 86_400_000

/** The wall clock of an instant in a time zone, as milliseconds read as UTC. */
function wallClock(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

/**
 * `2026-12-20T02:00` in a time zone, as an instant; null when it is not a
 * date and time. A time skipped by a clock change moves forward.
 */
export function localToInstant(value: string, timeZone: string): Date | null {
  if (!LOCAL.test(value)) return null
  const wanted = Date.parse(`${value}:00Z`)
  if (Number.isNaN(wanted)) return null
  let at = wanted - (wallClock(wanted, timeZone) - wanted)
  // Once more, for an offset that changes between the guess and the answer.
  at = wanted - (wallClock(at, timeZone) - at)
  return new Date(at)
}

/** An instant as `2026-12-20T02:00` in a time zone. */
export function instantToLocal(date: Date, timeZone: string): string {
  return new Date(wallClock(date.getTime(), timeZone)).toISOString().slice(0, 16)
}

/**
 * The first occurrence of a repeating window that has not ended at `after`:
 * the same wall-clock time every day or week in its time zone, as long as
 * the window. Null when the series stops before it.
 */
export function nextOccurrence(
  window: {
    startsAt: Date
    endsAt: Date
    repeat: MaintenanceRepeat
    repeatUntil: Date | null
    timeZone: string
  },
  after: Date,
): { startsAt: Date; endsAt: Date } | null {
  const length = window.endsAt.getTime() - window.startsAt.getTime()
  const step = REPEAT_DAYS[window.repeat] * DAY_MS
  const base = Date.parse(`${instantToLocal(window.startsAt, window.timeZone)}:00Z`)
  let k = Math.max(1, Math.floor((after.getTime() - window.endsAt.getTime()) / step))
  for (let i = 0; i < 1000; i++, k++) {
    const local = new Date(base + k * step).toISOString().slice(0, 16)
    const startsAt = localToInstant(local, window.timeZone)
    if (!startsAt) return null
    const endsAt = new Date(startsAt.getTime() + length)
    if (endsAt <= after) continue
    if (window.repeatUntil && startsAt > window.repeatUntil) return null
    return { startsAt, endsAt }
  }
  return null
}

export const MAINTENANCE_TITLE_MAX = 200
export const MAINTENANCE_BODY_MAX = 5000
/** A window longer than this is a mistake (or a monitor someone should pause). */
export const MAINTENANCE_MAX_DAYS = 31

/** What is wrong with a window, in a word the caller turns into a message; null when fine. */
export function checkMaintenance(input: MaintenanceInput): string | null {
  const title = input.title.trim()
  if (!title || title.length > MAINTENANCE_TITLE_MAX) return 'title'
  if (input.body && input.body.length > MAINTENANCE_BODY_MAX) return 'body'
  if (Number.isNaN(input.startsAt.getTime()) || Number.isNaN(input.endsAt.getTime())) return 'times'
  if (input.endsAt <= input.startsAt) return 'order'
  if (input.endsAt.getTime() - input.startsAt.getTime() > MAINTENANCE_MAX_DAYS * 86_400_000)
    return 'length'
  if (input.targets.length === 0) return 'targets'
  if (input.repeat) {
    if (!MAINTENANCE_REPEATS.includes(input.repeat)) return 'repeat'
    if (input.endsAt.getTime() - input.startsAt.getTime() >= REPEAT_DAYS[input.repeat] * DAY_MS)
      return 'repeatLength'
    if (input.repeatUntil && input.repeatUntil < input.startsAt) return 'repeatUntil'
  }
  return null
}

/**
 * Keeps only targets of the organization: products it owns, monitors of
 * those products. A monitor of a product that is also covered whole adds
 * nothing and is dropped.
 */
async function ownedTargets(db: Db, orgId: string, targets: MaintenanceTarget[]) {
  const projectIds = [...new Set(targets.map((t) => t.projectId))]
  if (projectIds.length === 0) return []
  const [projects, monitors] = await Promise.all([
    db
      .selectFrom('project')
      .select('id')
      .where('org_id', '=', orgId)
      .where('id', 'in', projectIds)
      .execute(),
    db
      .selectFrom('monitor')
      .select(['id', 'project_id'])
      .where('org_id', '=', orgId)
      .where('project_id', 'in', projectIds)
      .execute(),
  ])
  const owned = new Set(projects.map((p) => p.id))
  const monitorProject = new Map(monitors.map((m) => [m.id, m.project_id]))
  const whole = new Set(
    targets.filter((t) => t.monitorId === null && owned.has(t.projectId)).map((t) => t.projectId),
  )
  const kept = new Map<string, MaintenanceTarget>()
  for (const t of targets) {
    if (!owned.has(t.projectId)) continue
    if (t.monitorId === null) kept.set(`${t.projectId}|`, t)
    else if (!whole.has(t.projectId) && monitorProject.get(t.monitorId) === t.projectId)
      kept.set(`${t.projectId}|${t.monitorId}`, t)
  }
  return [...kept.values()]
}

/** Creates a window (no `id`) or replaces one. Null when the id is not the organization's or no target is left. */
export async function saveMaintenance(
  db: Db,
  orgId: string,
  input: MaintenanceInput,
  userId: string | null,
  id?: string,
  now = new Date(),
) {
  const targets = await ownedTargets(db, orgId, input.targets)
  if (targets.length === 0) return null
  return db.transaction().execute(async (trx) => {
    const values = {
      title: input.title.trim(),
      body: input.body?.trim() || null,
      starts_at: input.startsAt,
      ends_at: input.endsAt,
      updated_at: now,
      // Ending later again: the worker looks at its end again.
      ended_checked_at: null,
      repeat: input.repeat ?? null,
      repeat_until: input.repeat ? (input.repeatUntil ?? null) : null,
      time_zone: input.repeat ? (input.timeZone ?? 'UTC') : null,
    }
    let windowId: string
    if (id) {
      const row = await trx
        .updateTable('maintenance_window')
        .set(values)
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst()
      if (!row) return null
      windowId = row.id
      await trx.deleteFrom('maintenance_target').where('window_id', '=', windowId).execute()
    } else {
      windowId = uuidv7()
      await trx
        .insertInto('maintenance_window')
        .values({ id: windowId, org_id: orgId, created_by: userId, ...values })
        .execute()
      // Subscribers of the status pages hear about a window planned ahead (or on now).
      if (input.endsAt > now) {
        await trx
          .insertInto('status_notification')
          .values({ id: uuidv7(now.getTime()), org_id: orgId, maintenance_window_id: windowId })
          .execute()
      }
    }
    await trx
      .insertInto('maintenance_target')
      .values(
        targets.map((t) => ({
          window_id: windowId,
          project_id: t.projectId,
          monitor_id: t.monitorId,
        })),
      )
      .execute()
    return windowId
  })
}

export async function deleteMaintenance(db: Db, orgId: string, id: string) {
  const row = await db
    .deleteFrom('maintenance_window')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

/**
 * Ends a window now: one that started ends at `now`, one that has not started
 * is removed (it never happened), one that already ended is left alone. A
 * repeating window ends or skips only this occurrence: the worker moves it to
 * the next, and one not started moves at once (`skipped`).
 */
export async function endMaintenance(db: Db, orgId: string, id: string, now = new Date()) {
  const row = await db
    .selectFrom('maintenance_window')
    .select(['starts_at', 'ends_at', 'repeat', 'repeat_until', 'time_zone'])
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  if (!row) return null
  if (row.ends_at <= now) return 'ended' as const
  if (row.starts_at >= now) {
    if (row.repeat) {
      const next = nextOccurrence(
        {
          startsAt: row.starts_at,
          endsAt: row.ends_at,
          repeat: row.repeat,
          repeatUntil: row.repeat_until,
          timeZone: row.time_zone ?? 'UTC',
        },
        row.ends_at,
      )
      if (next) {
        await db
          .updateTable('maintenance_window')
          .set({ starts_at: next.startsAt, ends_at: next.endsAt, updated_at: now })
          .where('id', '=', id)
          .execute()
        return 'skipped' as const
      }
    }
    await deleteMaintenance(db, orgId, id)
    return 'removed' as const
  }
  if (row.repeat) {
    // This occurrence ends now and is kept (the worker checks its end); the
    // series moves on with its own length.
    const next = nextOccurrence(
      {
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        repeat: row.repeat,
        repeatUntil: row.repeat_until,
        timeZone: row.time_zone ?? 'UTC',
      },
      row.ends_at,
    )
    if (next) {
      await db.transaction().execute(async (trx) => {
        const w = await trx
          .selectFrom('maintenance_window')
          .selectAll()
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
        await copyOccurrence(trx, w, now, null)
        await trx
          .updateTable('maintenance_window')
          .set({ starts_at: next.startsAt, ends_at: next.endsAt, updated_at: now })
          .where('id', '=', id)
          .execute()
      })
      return 'ended' as const
    }
  }
  await db
    .updateTable('maintenance_window')
    .set({ ends_at: now, updated_at: now })
    .where('id', '=', id)
    .execute()
  return 'ended' as const
}

export interface MaintenanceWindow {
  id: string
  title: string
  body: string | null
  startsAt: Date
  endsAt: Date
  createdBy: string | null
  repeat: MaintenanceRepeat | null
  repeatUntil: Date | null
  /** A past occurrence of a repeating window: its id. */
  seriesId: string | null
  targets: {
    projectId: string
    projectName: string
    monitorId: string | null
    monitorName: string | null
  }[]
}

/**
 * Windows of an organization that end after `since` (default: every one),
 * soonest first, with what they cover. `projectIds` keeps the ones touching
 * those products.
 */
export async function listMaintenance(
  db: Db,
  orgId: string,
  options: { since?: Date; projectIds?: string[] } = {},
): Promise<MaintenanceWindow[]> {
  if (options.projectIds?.length === 0) return []
  const rows = await db
    .selectFrom('maintenance_window as w')
    .innerJoin('maintenance_target as t', 't.window_id', 'w.id')
    .innerJoin('project as p', 'p.id', 't.project_id')
    .leftJoin('monitor as m', 'm.id', 't.monitor_id')
    .select([
      'w.id',
      'w.title',
      'w.body',
      'w.starts_at',
      'w.ends_at',
      'w.created_by',
      'w.repeat',
      'w.repeat_until',
      'w.series_id',
      't.project_id',
      'p.name as project_name',
      't.monitor_id',
      'm.name as monitor_name',
    ])
    .where('w.org_id', '=', orgId)
    .$if(Boolean(options.since), (q) => q.where('w.ends_at', '>', options.since as Date))
    .orderBy('w.starts_at')
    .orderBy('w.id')
    .orderBy('p.name')
    .execute()
  const byId = new Map<string, MaintenanceWindow>()
  for (const r of rows) {
    const w = byId.get(r.id) ?? {
      id: r.id,
      title: r.title,
      body: r.body,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      createdBy: r.created_by,
      repeat: r.repeat,
      repeatUntil: r.repeat_until,
      seriesId: r.series_id,
      targets: [],
    }
    w.targets.push({
      projectId: r.project_id,
      projectName: r.project_name,
      monitorId: r.monitor_id,
      monitorName: r.monitor_name,
    })
    byId.set(r.id, w)
  }
  const windows = [...byId.values()]
  const wanted = options.projectIds ? new Set(options.projectIds) : null
  return wanted ? windows.filter((w) => w.targets.some((t) => wanted.has(t.projectId))) : windows
}

/** Does this window cover this monitor (of this product)? */
export function covers(
  targets: { projectId: string; monitorId: string | null }[],
  projectId: string,
  monitorId: string | null,
) {
  return targets.some(
    (t) => t.projectId === projectId && (t.monitorId === null || t.monitorId === monitorId),
  )
}

/**
 * Is a product (or one of its monitors) under maintenance at `at`? A product
 * emergency with no monitor (an error spike) counts only a window on the
 * whole product.
 */
export async function underMaintenance(
  db: Db,
  orgId: string,
  projectId: string,
  monitorId: string | null,
  at: Date,
) {
  const row = await db
    .selectFrom('maintenance_window as w')
    .innerJoin('maintenance_target as t', 't.window_id', 'w.id')
    .select('w.id')
    .where('w.org_id', '=', orgId)
    .where('w.starts_at', '<=', at)
    .where('w.ends_at', '>', at)
    .where('t.project_id', '=', projectId)
    .where((eb) =>
      monitorId
        ? eb.or([eb('t.monitor_id', 'is', null), eb('t.monitor_id', '=', monitorId)])
        : eb('t.monitor_id', 'is', null),
    )
    .limit(1)
    .executeTakeFirst()
  return Boolean(row)
}

/**
 * Monitors still down when a window over them ended, across every
 * organization: their down emergency did not open during the window, and
 * nothing else will open it, since they do not change state again. Windows
 * looked at are marked, so each end is handled once.
 */
export async function takeEndedMaintenance(db: Db, now: Date) {
  return db.transaction().execute(async (trx) => {
    const ended = await trx
      .updateTable('maintenance_window')
      .set({ ended_checked_at: now })
      .where('ended_checked_at', 'is', null)
      .where('ends_at', '<=', now)
      .returning(['id', 'repeat'])
      .execute()
    if (ended.length === 0) return []
    const down = await trx
      .selectFrom('maintenance_target as t')
      .innerJoin('monitor as m', (join) =>
        join
          .onRef('m.project_id', '=', 't.project_id')
          .on((eb) =>
            eb.or([eb('t.monitor_id', 'is', null), eb('t.monitor_id', '=', eb.ref('m.id'))]),
          ),
      )
      .select(['m.id', 'm.org_id', 'm.project_id', 'm.name', 'm.kind', 'm.url', 'm.status_since'])
      .distinct()
      .where(
        't.window_id',
        'in',
        ended.map((w) => w.id),
      )
      .where('m.status', '=', 'down')
      .where('m.paused', '=', false)
      .execute()
    for (const w of ended) if (w.repeat) await advanceRepeating(trx, w.id, now)
    return down
  })
}

/**
 * A repeating window whose occurrence ended: the occurrence stays as a plain
 * window (the list, the status pages' history and their uptime keep it) and
 * the row moves to the next occurrence, or stays ended when the series is over.
 */
async function advanceRepeating(db: Db, id: string, now: Date) {
  const w = await db
    .selectFrom('maintenance_window')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst()
  if (!w?.repeat) return
  const next = nextOccurrence(
    {
      startsAt: w.starts_at,
      endsAt: w.ends_at,
      repeat: w.repeat,
      repeatUntil: w.repeat_until,
      timeZone: w.time_zone ?? 'UTC',
    },
    now,
  )
  if (!next) return
  await copyOccurrence(db, w, w.ends_at, now)
  await db
    .updateTable('maintenance_window')
    .set({
      starts_at: next.startsAt,
      ends_at: next.endsAt,
      ended_checked_at: null,
      updated_at: now,
    })
    .where('id', '=', id)
    .execute()
}

/** Keeps one occurrence of a repeating window as a plain window of the series. */
async function copyOccurrence(
  db: Db,
  w: {
    id: string
    org_id: string
    title: string
    body: string | null
    starts_at: Date
    created_by: string | null
  },
  endsAt: Date,
  endedCheckedAt: Date | null,
) {
  const copyId = uuidv7(w.starts_at.getTime())
  await db
    .insertInto('maintenance_window')
    .values({
      id: copyId,
      org_id: w.org_id,
      title: w.title,
      body: w.body,
      starts_at: w.starts_at,
      ends_at: endsAt,
      created_by: w.created_by,
      ended_checked_at: endedCheckedAt,
      series_id: w.id,
    })
    .execute()
  const targets = await db
    .selectFrom('maintenance_target')
    .select(['project_id', 'monitor_id'])
    .where('window_id', '=', w.id)
    .execute()
  if (targets.length > 0) {
    await db
      .insertInto('maintenance_target')
      .values(targets.map((t) => ({ window_id: copyId, ...t })))
      .execute()
  }
}
