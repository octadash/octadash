import { describe, expect, it } from 'vitest'
import { runResult } from './backups'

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
