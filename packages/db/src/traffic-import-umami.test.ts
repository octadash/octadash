import { describe, expect, it } from 'vitest'
import { csvLines, parseUmami, umamiBrowser, umamiSystem, umamiTime } from './traffic-import-umami'

const HEADER =
  'event_id,website_id,session_id,visit_id,created_at,url_path,url_query,referrer_domain,page_title,event_type,event_name,hostname,browser,os,device,screen,language,country,subdivision1,city'

function line(fields: Record<string, string>) {
  const columns = HEADER.split(',')
  return columns.map((c) => fields[c] ?? '').join(',')
}

const csv = [
  HEADER,
  // Visitor a: three pages on 1 March (São Paulo), from Google with a campaign.
  line({
    session_id: 'a',
    created_at: '2024-03-01 13:00:00',
    url_path: '/',
    url_query: 'utm_source=news&utm_medium=email&utm_campaign=march',
    referrer_domain: 'www.google.com',
    page_title: 'Home',
    event_type: '1',
    hostname: 'example.com',
    browser: 'chrome',
    os: 'Mac OS',
    device: 'laptop',
    country: 'BR',
    subdivision1: 'BR-SP',
    city: 'São Paulo',
    screen: '1440x900',
    language: 'pt-BR',
  }),
  line({
    session_id: 'a',
    created_at: '2024-03-01 13:01:00',
    url_path: '/pricing',
    referrer_domain: 'example.com',
    event_type: '1',
    hostname: 'example.com',
    browser: 'chrome',
    os: 'Mac OS',
    device: 'laptop',
    country: 'BR',
  }),
  line({
    session_id: 'a',
    created_at: '2024-03-01 13:02:30',
    url_path: '/signup',
    event_type: '1',
    browser: 'chrome',
    os: 'Mac OS',
    device: 'laptop',
    country: 'BR',
  }),
  line({
    session_id: 'a',
    created_at: '2024-03-01 13:02:40',
    url_path: '/signup',
    event_type: '2',
    event_name: 'signup',
  }),
  // Visitor b: one page, direct, from an iPhone; 02:30 UTC is still 29 February in São Paulo.
  line({
    session_id: 'b',
    created_at: '2024-03-01 02:30:00',
    url_path: '/blog',
    event_type: '1',
    browser: 'ios',
    os: 'iOS',
    device: 'mobile',
    country: 'us',
  }),
  // A performance line is skipped.
  line({ session_id: 'c', created_at: '2024-03-01 13:00:00', url_path: '/', event_type: '5' }),
].join('\n')

describe('Umami import', () => {
  it('reads CSV lines with quotes and line breaks', () => {
    expect([...csvLines('a,b\n"x, ""y""","1\n2"\n')]).toEqual([
      ['a', 'b'],
      ['x, "y"', '1\n2'],
    ])
  })

  it('reads Umami times as UTC', () => {
    expect(umamiTime('2024-03-01 13:00:00')).toBe(Date.UTC(2024, 2, 1, 13))
    expect(umamiTime('2024-03-01T13:00:00.000Z')).toBe(Date.UTC(2024, 2, 1, 13))
    expect(umamiTime('yesterday')).toBeNull()
  })

  it('names browsers and systems as the Octadash script does', () => {
    expect(umamiBrowser('edge-chromium')).toBe('Edge')
    expect(umamiBrowser('ios')).toBe('Safari')
    expect(umamiSystem('Windows 10')).toBe('Windows')
    expect(umamiSystem('Android OS')).toBe('Android')
  })

  it('counts visits, bounces, entries and exits by day in the time zone', () => {
    const parsed = parseUmami([{ name: 'umami.csv', text: csv }], 'America/Sao_Paulo')
    if ('kind' in parsed) throw new Error(parsed.kind)
    const rows = parsed.rows
    const of = (kind: string, day: string, value = '') =>
      rows.filter((r) => r.kind === kind && r.day === day && r.value === value)

    const [first] = of('total', '2024-03-01')
    expect(first).toMatchObject({ visitors: 1, visits: 1, pageviews: 3, bounces: 0, events: 1 })
    expect(first?.duration).toBe(150)
    const [before] = of('total', '2024-02-29')
    expect(before).toMatchObject({ visitors: 1, visits: 1, pageviews: 1, bounces: 1 })

    expect(of('entry', '2024-03-01', '/')[0]).toMatchObject({ visits: 1 })
    expect(of('exit', '2024-03-01', '/signup')[0]).toMatchObject({ visits: 1 })
    expect(of('page', '2024-03-01', '/pricing')[0]).toMatchObject({ visitors: 1, pageviews: 1 })
    expect(of('event', '2024-03-01', 'signup')[0]).toMatchObject({ visitors: 1, events: 1 })
    expect(of('browser', '2024-03-01', 'Chrome')[0]?.pageviews).toBe(3)
    expect(of('os', '2024-02-29', 'iOS')[0]?.pageviews).toBe(1)
    expect(of('device', '2024-03-01', 'desktop')[0]?.visitors).toBe(1)
    expect(of('country', '2024-02-29', 'US')).toHaveLength(1)
    expect(of('city', '2024-03-01', 'São Paulo')).toHaveLength(1)

    const sources = rows.filter((r) => r.kind === 'source')
    expect(sources).toContainEqual(
      expect.objectContaining({
        day: '2024-03-01',
        referrer_host: 'google.com',
        utm_source: 'news',
        utm_medium: 'email',
        utm_campaign: 'march',
        visits: 1,
      }),
    )
    expect(sources).toContainEqual(
      expect.objectContaining({ day: '2024-02-29', referrer_host: '', bounces: 1 }),
    )
    expect(rows.some((r) => r.raw.includes('utm_'))).toBe(false)
  })

  it('asks for the columns it needs and refuses a line without a session', () => {
    expect(parseUmami([{ name: 'x.csv', text: 'created_at,url_path\n' }], 'UTC')).toEqual({
      kind: 'columns',
      file: 'x.csv',
      column: 'session_id',
    })
    const bad = `${HEADER}\n${line({ created_at: '2024-03-01 10:00:00', url_path: '/', event_type: '1' })}`
    expect(parseUmami([{ name: 'x.csv', text: bad }], 'UTC')).toEqual({
      kind: 'line',
      file: 'x.csv',
      line: 2,
    })
  })
})
