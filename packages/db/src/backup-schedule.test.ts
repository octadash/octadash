import { describe, expect, it } from 'vitest'
import { backupSlot, nextBackupSlot } from './backup-schedule'

const zone = 'America/Sao_Paulo'

describe('nextBackupSlot', () => {
  it('is today when the time has not come yet, at any hour', () => {
    // 13:24 in São Paulo (16:24 UTC).
    const now = new Date('2026-12-17T16:24:00Z')
    expect(nextBackupSlot({ time: '13:28', timeZone: zone }, now).toISOString()).toBe(
      '2026-12-17T16:28:00.000Z',
    )
    expect(nextBackupSlot({ time: '23:30', timeZone: zone }, now).toISOString()).toBe(
      '2026-12-18T02:30:00.000Z',
    )
    expect(backupSlot({ time: '13:28', timeZone: zone }, now).toISOString()).toBe(
      '2026-12-16T16:28:00.000Z',
    )
  })

  it('is tomorrow once the time passed', () => {
    const now = new Date('2026-12-17T16:24:00Z')
    expect(nextBackupSlot({ time: '03:00', timeZone: zone }, now).toISOString()).toBe(
      '2026-12-18T06:00:00.000Z',
    )
    expect(nextBackupSlot({ time: '00:30', timeZone: zone }, now).toISOString()).toBe(
      '2026-12-18T03:30:00.000Z',
    )
  })

  it('keeps the local time across a daylight saving change', () => {
    // New York moves to summer time on 2027-03-14.
    const now = new Date('2027-03-13T12:00:00Z')
    expect(nextBackupSlot({ time: '03:00', timeZone: 'America/New_York' }, now).toISOString()).toBe(
      '2027-03-14T07:00:00.000Z',
    )
  })
})
