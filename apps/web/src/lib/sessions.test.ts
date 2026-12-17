import { describe, expect, it } from 'vitest'
import { browserAndSystem, sessionRows } from './sessions'

describe('sessions', () => {
  it('names the browser and the system', () => {
    expect(
      browserAndSystem(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      ),
    ).toEqual({ browser: 'Chrome', os: 'macOS' })
    expect(
      browserAndSystem(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      ),
    ).toEqual({ browser: 'Safari', os: 'iOS' })
    expect(browserAndSystem(null)).toEqual({ browser: '', os: '' })
  })

  it('lists this session first, then the most recently used, without tokens', () => {
    const rows = sessionRows(
      [
        { id: 'a', token: 't-a', createdAt: '2026-12-01', updatedAt: '2026-12-02' },
        { id: 'b', token: 't-b', createdAt: '2026-12-01', updatedAt: '2026-12-10' },
        { id: 'c', token: 't-c', createdAt: '2026-12-01', updatedAt: '2026-12-01' },
      ] as never,
      'c',
    )
    expect(rows.map((r) => [r.id, r.current])).toEqual([
      ['c', true],
      ['b', false],
      ['a', false],
    ])
    expect(JSON.stringify(rows)).not.toContain('t-b')
  })
})
