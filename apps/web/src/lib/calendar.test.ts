import { describe, expect, it } from 'vitest'
import { calendarFeed } from './calendar'

describe('calendarFeed', () => {
  const now = new Date('2026-12-16T03:00:00Z')

  it('writes one event per turn, in UTC, with CRLF lines', () => {
    const feed = calendarFeed(
      'On call · Ana',
      [
        {
          uid: 'a@octadash',
          from: new Date('2026-12-14T12:00:00Z'),
          to: new Date('2026-12-21T12:00:00Z'),
          summary: 'On call: Primary, Ops; team',
        },
      ],
      now,
    )
    expect(feed).toContain('BEGIN:VCALENDAR\r\nVERSION:2.0')
    expect(feed).toContain('DTSTART:20261214T120000Z')
    expect(feed).toContain('DTEND:20261221T120000Z')
    expect(feed).toContain('SUMMARY:On call: Primary\\, Ops; team')
    expect(feed.endsWith('END:VCALENDAR\r\n')).toBe(true)
  })

  it('folds long lines without cutting a character', () => {
    const feed = calendarFeed(
      'x',
      [{ uid: 'u', from: now, to: now, summary: 'Plantão '.repeat(20) }],
      now,
    )
    const lines = feed.split('\r\n')
    for (const line of lines) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75)
    expect(feed.replace(/\r\n /g, '')).toContain('Plantão '.repeat(20).trim())
  })
})
