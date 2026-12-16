import { describe, expect, it } from 'vitest'
import { ackMs, type ResponseRow, resolveMs, responseBy, responseStats } from './incident-response'

const T0 = new Date('2026-12-01T10:00:00Z')
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)

function row(over: Partial<ResponseRow> = {}): ResponseRow {
  return {
    id: 'i1',
    project_id: 'p1',
    kind: 'monitor_down',
    level: 'emergency',
    data: {},
    started_at: T0,
    notify_after: at(2),
    resolved_at: null,
    took_at: null,
    took_by: null,
    postmortem: null,
    ...over,
  }
}

describe('ackMs', () => {
  it('counts from when people were told', () => {
    expect(ackMs(row({ took_at: at(7) }))).toBe(5 * 60_000)
  })
  it('is zero when taken before the message went out', () => {
    expect(ackMs(row({ took_at: at(1) }))).toBe(0)
  })
  it('is null when nobody took it', () => {
    expect(ackMs(row())).toBeNull()
  })
})

describe('resolveMs', () => {
  it('counts from the start to the end', () => {
    expect(resolveMs(row({ resolved_at: at(30) }))).toBe(30 * 60_000)
    expect(resolveMs(row())).toBeNull()
  })
})

describe('responseStats', () => {
  it('averages only what happened', () => {
    const stats = responseStats([
      row({ id: 'a', took_at: at(4), resolved_at: at(20) }),
      row({ id: 'b', took_at: at(8), resolved_at: at(40) }),
      row({ id: 'c' }),
    ])
    expect(stats).toEqual({
      count: 3,
      taken: 2,
      resolved: 2,
      open: 1,
      mttaMs: 4 * 60_000,
      mttrMs: 30 * 60_000,
    })
  })
  it('has no means without data', () => {
    expect(responseStats([])).toMatchObject({ count: 0, mttaMs: null, mttrMs: null })
  })
})

describe('responseBy', () => {
  it('counts a row under each of its keys, biggest first', () => {
    const rows = [
      row({ id: 'a', project_id: 'p1' }),
      row({ id: 'b', project_id: 'p2' }),
      row({ id: 'c', project_id: 'p2' }),
    ]
    const groups = new Map([
      ['p1', ['g1']],
      ['p2', ['g1', 'g2']],
    ])
    const by = responseBy(rows, (r) => groups.get(r.project_id) ?? [])
    expect(by.map((b) => [b.key, b.stats.count])).toEqual([
      ['g1', 3],
      ['g2', 2],
    ])
  })
})
