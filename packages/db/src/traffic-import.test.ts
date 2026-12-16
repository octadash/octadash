import { describe, expect, it } from 'vitest'
import { parseCsv, parsePlausible, plausibleTable, sourceHost } from './traffic-import'

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, commas and line breaks inside quotes', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\n"two\nlines",3\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['two\nlines', '3'],
    ])
  })
})

describe('plausibleTable', () => {
  it('names the table from the file, with or without its days', () => {
    expect(plausibleTable('imported_visitors_20240101_20241231.csv')).toBe('imported_visitors')
    expect(plausibleTable('export/imported_entry_pages_20240101_20241231.csv')).toBe(
      'imported_entry_pages',
    )
    expect(plausibleTable('imported_pages.csv')).toBe('imported_pages')
    expect(plausibleTable('visitors.csv')).toBeNull()
  })
})

describe('sourceHost', () => {
  it('takes the referrer, else the site the source stands for', () => {
    expect(sourceHost('Google', '')).toBe('google.com')
    expect(sourceHost('Example', 'https://www.example.org/post')).toBe('example.org')
    expect(sourceHost('Direct / None', '')).toBe('')
    expect(sourceHost('news.example.com', '')).toBe('news.example.com')
    expect(sourceHost('ChatGPT', '')).toBe('chatgpt.com')
  })
})

describe('parsePlausible', () => {
  const visitors = {
    name: 'imported_visitors_20240101_20240102.csv',
    text: 'date,visitors,pageviews,bounces,visits,visit_duration\n2024-01-01,10,25,4,12,600\n2024-01-02,8,20,3,9,450\n',
  }

  it('turns each line into a row by day, with names as Octadash writes them', () => {
    const parsed = parsePlausible([
      visitors,
      {
        name: 'imported_sources_20240101_20240102.csv',
        text: 'date,source,referrer,utm_source,utm_medium,utm_campaign,utm_content,utm_term,pageviews,visitors,visits,visit_duration,bounces\n2024-01-01,Google,,,,,,,9,4,5,120,2\n',
      },
      {
        name: 'imported_browsers_20240101_20240102.csv',
        text: 'date,browser,browser_version,visitors,visits,visit_duration,bounces,pageviews\n2024-01-01,Microsoft Edge,120,3,3,10,1,5\n',
      },
      {
        name: 'imported_operating_systems_20240101_20240102.csv',
        text: 'date,operating_system,operating_system_version,visitors,visits,visit_duration,bounces,pageviews\n2024-01-01,Mac,14,3,3,10,1,5\n',
      },
      {
        name: 'imported_devices_20240101_20240102.csv',
        text: 'date,device,visitors,visits,visit_duration,bounces,pageviews\n2024-01-01,Laptop,3,3,10,1,5\n',
      },
      {
        name: 'imported_entry_pages_20240101_20240102.csv',
        text: 'date,entry_page,visitors,entrances,visit_duration,bounces,pageviews\n2024-01-01,/,6,7,300,2,15\n',
      },
    ])
    if ('kind' in parsed) throw new Error(parsed.kind)
    expect(parsed.tables).toHaveLength(6)
    const [first] = parsed.rows
    expect(first).toMatchObject({
      day: '2024-01-01',
      kind: 'total',
      visitors: 10,
      pageviews: 25,
      visits: 12,
      bounces: 4,
      duration: 600,
    })
    expect(JSON.parse(first?.raw ?? '{}')).toMatchObject({ date: '2024-01-01', visitors: '10' })
    const of = (kind: string) => parsed.rows.find((r) => r.kind === kind)
    expect(of('source')).toMatchObject({ referrer_host: 'google.com', visitors: 4, visits: 5 })
    expect(of('browser')?.value).toBe('Edge')
    expect(of('os')?.value).toBe('macOS')
    expect(of('device')?.value).toBe('desktop')
    expect(of('entry')).toMatchObject({ value: '/', visits: 7, bounces: 2 })
  })

  it('needs the visitors file, known files and whole lines', () => {
    expect(parsePlausible([])).toEqual({ kind: 'visitors' })
    expect(parsePlausible([{ name: 'report.csv', text: 'a\n1\n' }])).toEqual({
      kind: 'file',
      file: 'report.csv',
    })
    expect(
      parsePlausible([{ name: 'imported_visitors.csv', text: 'date,visitors\n2024-01-01,1\n' }]),
    ).toEqual({ kind: 'columns', file: 'imported_visitors.csv', column: 'pageviews' })
    expect(
      parsePlausible([
        { name: 'imported_visitors.csv', text: 'date,visitors,pageviews\n01/01/2024,1,2\n' },
      ]),
    ).toEqual({ kind: 'line', file: 'imported_visitors.csv', line: 2 })
    expect(
      parsePlausible([
        { name: 'imported_visitors.csv', text: 'date,visitors,pageviews\n2024-01-01,-1,2\n' },
      ]),
    ).toEqual({ kind: 'line', file: 'imported_visitors.csv', line: 2 })
  })
})
