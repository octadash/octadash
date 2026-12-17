import { sql } from 'kysely'
import type { Db } from './client'
import { localDayOf, zonedInstant } from './oncall'
import { isTimeZone } from './organization'

/**
 * The backups the worker makes on its own: one a day at `time` in `timeZone`,
 * checked right after when `verify` is on. One schedule for the whole
 * install, like the backups themselves.
 */
export interface BackupSchedule {
  /** "03:00", local to `timeZone`. */
  time: string
  timeZone: string
  verify: boolean
  /** When it was last saved: a moment that passed before then was not missed. */
  savedAt: string
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function isBackupTime(value: string): boolean {
  return TIME.test(value)
}

function parseSchedule(raw: unknown): BackupSchedule | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.time !== 'string' || !isBackupTime(value.time)) return null
  if (typeof value.timeZone !== 'string' || !isTimeZone(value.timeZone)) return null
  return {
    time: value.time,
    timeZone: value.timeZone,
    verify: value.verify !== false,
    savedAt: typeof value.savedAt === 'string' ? value.savedAt : new Date(0).toISOString(),
  }
}

/** The latest scheduled moment at or before `now`. */
export function backupSlot(schedule: Pick<BackupSchedule, 'time' | 'timeZone'>, now: Date): Date {
  const { day } = localDayOf(now, schedule.timeZone)
  const today = zonedInstant(day, schedule.time, schedule.timeZone)
  if (today.getTime() <= now.getTime()) return today
  const yesterday = new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  return zonedInstant(yesterday, schedule.time, schedule.timeZone)
}

/** The next scheduled moment after `now`. */
export function nextBackupSlot(
  schedule: Pick<BackupSchedule, 'time' | 'timeZone'>,
  now: Date,
): Date {
  const last = backupSlot(schedule, now)
  // The next calendar day, local: 23 to 25 hours later, with daylight saving.
  const { day } = localDayOf(last, schedule.timeZone)
  const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  return zonedInstant(next, schedule.time, schedule.timeZone)
}

export async function getBackupSchedule(db: Db) {
  const row = await db
    .selectFrom('octadash_instance')
    .select(['backup_schedule', 'backup_slot'])
    .orderBy('created_at')
    .limit(1)
    .executeTakeFirst()
  return { schedule: parseSchedule(row?.backup_schedule), slot: row?.backup_slot ?? null }
}

/**
 * Turns the schedule on (or changes it), or off with null. The moment that
 * already passed today counts as taken: the first backup is the next one.
 */
export async function setBackupSchedule(
  db: Db,
  input: { time: string; timeZone: string; verify: boolean } | null,
  now = new Date(),
): Promise<BackupSchedule | null> {
  if (!input) {
    await db.updateTable('octadash_instance').set({ backup_schedule: null }).execute()
    return null
  }
  if (!isBackupTime(input.time)) throw new Error(`Not a time: ${input.time} (use HH:MM)`)
  if (!isTimeZone(input.timeZone)) throw new Error(`Not a time zone: ${input.timeZone}`)
  const schedule: BackupSchedule = { ...input, savedAt: now.toISOString() }
  await db
    .updateTable('octadash_instance')
    .set({ backup_schedule: JSON.stringify(schedule), backup_slot: backupSlot(schedule, now) })
    .execute()
  return schedule
}

/**
 * Takes the scheduled moment `slot` for this worker: true for exactly one
 * caller, however many workers ask at once.
 */
export async function claimBackupSlot(db: Db, slot: Date): Promise<boolean> {
  const claimed = await db
    .updateTable('octadash_instance')
    .set({ backup_slot: slot })
    .where('backup_schedule', 'is not', null)
    .where((eb) => eb.or([eb('backup_slot', 'is', null), eb('backup_slot', '<', slot)]))
    .returning(sql<number>`1`.as('claimed'))
    .execute()
  return claimed.length > 0
}
