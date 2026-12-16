import type { BackupSchedule } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { backupHealth, runResult } from './backups'

const schedule: BackupSchedule = {
  time: '03:00',
  timeZone: 'UTC',
  verify: true,
  savedAt: '2026-12-01T00:00:00.000Z',
}
const at = (iso: string) => new Date(iso)
const run = (kind: 'backup' | 'verify', startedAt: string, ok: boolean | null, error?: string) => ({
  kind,
  startedAt: at(startedAt),
  ok,
  error: error ?? null,
})

describe('backupHealth', () => {
  it('is off without a schedule', () => {
    expect(backupHealth(null, [], at('2026-12-16T12:00:00Z'))).toEqual({ state: 'off' })
  })

  it('is ok when a backup since the last moment worked, and says the next one', () => {
    const health = backupHealth(
      schedule,
      [run('verify', '2026-12-16T03:10:00Z', true), run('backup', '2026-12-16T03:01:00Z', true)],
      at('2026-12-16T12:00:00Z'),
    )
    expect(health).toMatchObject({ state: 'ok', next: at('2026-12-17T03:00:00Z') })
  })

  it('fails when the backup or its check failed', () => {
    const now = at('2026-12-16T12:00:00Z')
    expect(
      backupHealth(schedule, [run('backup', '2026-12-16T03:01:00Z', false, 'bucket full')], now),
    ).toMatchObject({ state: 'failed', error: 'bucket full' })
    expect(
      backupHealth(
        schedule,
        [
          run('verify', '2026-12-16T03:20:00Z', false, 'broken dump'),
          run('backup', '2026-12-16T03:01:00Z', true),
        ],
        now,
      ),
    ).toMatchObject({ state: 'failed', error: 'broken dump' })
  })

  it('is running, then stopped reads as failed after hours with no end', () => {
    const runs = [run('backup', '2026-12-16T03:01:00Z', null)]
    expect(backupHealth(schedule, runs, at('2026-12-16T04:00:00Z')).state).toBe('running')
    expect(backupHealth(schedule, runs, at('2026-12-16T12:00:00Z')).state).toBe('failed')
  })

  it('is late hours after the moment with no backup, but not on the day it was turned on', () => {
    const old = [run('backup', '2026-12-15T03:01:00Z', true)]
    expect(backupHealth(schedule, old, at('2026-12-16T04:00:00Z')).state).toBe('waiting')
    expect(backupHealth(schedule, old, at('2026-12-16T05:30:00Z'))).toMatchObject({
      state: 'late',
      slot: at('2026-12-16T03:00:00Z'),
    })
    expect(
      backupHealth(
        { ...schedule, savedAt: '2026-12-16T10:00:00.000Z' },
        [],
        at('2026-12-16T12:00:00Z'),
      ).state,
    ).toBe('waiting')
  })
})

describe('runResult', () => {
  const now = Date.parse('2026-12-16T12:00:00Z')
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000)

  it('reads a finished run as it ended', () => {
    expect(runResult({ ok: true, startedAt: at(1) }, now)).toBe('ok')
    expect(runResult({ ok: false, startedAt: at(1) }, now)).toBe('failed')
  })

  it('takes a run with no end for hours as stopped, not running', () => {
    expect(runResult({ ok: null, startedAt: at(1) }, now)).toBe('running')
    expect(runResult({ ok: null, startedAt: at(7) }, now)).toBe('stopped')
  })
})
