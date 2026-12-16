import { describe, expect, it } from 'vitest'
import { instantToLocal, localToInstant, maintenancePhase } from './maintenance'

describe('maintenance times', () => {
  it('reads the wall clock of the organization', () => {
    expect(localToInstant('2026-12-20T02:00', 'America/Sao_Paulo')?.toISOString()).toBe(
      '2026-12-20T05:00:00.000Z',
    )
    expect(localToInstant('2026-07-01T10:30', 'Europe/Lisbon')?.toISOString()).toBe(
      '2026-07-01T09:30:00.000Z',
    )
    expect(localToInstant('2026-12-20T02:00', 'UTC')?.toISOString()).toBe(
      '2026-12-20T02:00:00.000Z',
    )
    expect(localToInstant('tomorrow', 'UTC')).toBeNull()
    expect(localToInstant('2026-13-40T02:00', 'UTC')).toBeNull()
  })

  it('writes an instant back the same way', () => {
    const at = new Date('2026-12-20T05:00:00Z')
    expect(instantToLocal(at, 'America/Sao_Paulo')).toBe('2026-12-20T02:00')
    expect(localToInstant(instantToLocal(at, 'Asia/Kolkata'), 'Asia/Kolkata')?.getTime()).toBe(
      at.getTime(),
    )
  })

  it('says whether a window is on, ahead or over', () => {
    const w = {
      startsAt: new Date('2026-12-20T05:00:00Z'),
      endsAt: new Date('2026-12-20T06:00:00Z'),
    }
    expect(maintenancePhase(w, new Date('2026-12-20T04:59:00Z'))).toBe('next')
    expect(maintenancePhase(w, new Date('2026-12-20T05:00:00Z'))).toBe('now')
    expect(maintenancePhase(w, new Date('2026-12-20T06:00:00Z'))).toBe('past')
  })
})
