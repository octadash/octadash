import { describe, expect, it } from 'vitest'
import { anthropicCosts } from './anthropic'
import { openaiCosts } from './openai'
import { openrouter, openrouterCosts, openrouterRest } from './openrouter'
import { splitCost, tagOwner } from './split'

describe('openai costs', () => {
  it('turns daily buckets into items in cents, per project and line item', () => {
    const items = openaiCosts({
      data: [
        {
          start_time: 1_764_288_000,
          end_time: 1_764_374_400,
          results: [
            {
              amount: { value: 1.25, currency: 'usd' },
              line_item: 'gpt-5, input',
              project_id: 'proj_a',
            },
            { amount: { value: 0, currency: 'usd' }, line_item: null, project_id: null },
          ],
        },
      ],
      has_more: false,
      next_page: null,
    })
    expect(items).toEqual([
      {
        at: new Date(1_764_288_000_000),
        hours: 24,
        tag: 'proj_a',
        lineItem: 'gpt-5, input',
        amount: 125,
        currency: 'USD',
      },
    ])
  })
})

describe('openai keys', () => {
  it('tags a cost with its project and key when OpenAI says which key spent it', () => {
    const items = openaiCosts({
      data: [
        {
          start_time: 1_764_288_000,
          end_time: 1_764_374_400,
          results: [
            {
              amount: { value: 0.5, currency: 'usd' },
              line_item: 'gpt-5, input',
              project_id: 'proj_a',
              api_key_id: 'key_site',
            },
            {
              amount: { value: 0.25, currency: 'usd' },
              line_item: 'file search',
              project_id: 'proj_a',
              api_key_id: null,
            },
          ],
        },
      ],
      has_more: false,
      next_page: null,
    })
    expect(items.map((i) => i.tag)).toEqual(['proj_a/key_site', 'proj_a'])
  })
})

describe('anthropic costs', () => {
  it('reads cents from decimal strings, per workspace and model, in hours', () => {
    const items = anthropicCosts({
      data: [
        {
          starting_at: '2026-11-28T10:00:00Z',
          ending_at: '2026-11-28T11:00:00Z',
          group: { workspace_id: 'wrkspc_1', model: 'claude-opus-5-5' },
          cost: { amount: '412.500000', currency: 'USD' },
        },
      ],
      has_more: false,
      next_page: null,
    })
    expect(items[0]).toMatchObject({ hours: 1, tag: 'wrkspc_1', amount: 412.5, currency: 'USD' })
  })
})

describe('splitCost', () => {
  const shares = [
    { projectId: 'shop', tags: ['proj_shop'], rest: true, percent: 75 },
    { projectId: 'app', tags: ['proj_app'], rest: true, percent: 25 },
    { projectId: 'blog', tags: [], rest: false, percent: null },
  ]

  it('gives a tagged cost to the product that claims the tag', () => {
    expect(splitCost({ tag: 'proj_app', amount: 100 }, shares, 'equal')).toEqual(
      new Map([['app', 100]]),
    )
  })

  it('gives a key to the product that claims it before the one that claims its project', () => {
    const nested = [
      { projectId: 'site', tags: ['proj_all'], rest: false, percent: null },
      { projectId: 'app', tags: ['proj_all/key_app'], rest: false, percent: null },
    ]
    expect(splitCost({ tag: 'proj_all/key_app', amount: 10 }, nested, 'equal')).toEqual(
      new Map([['app', 10]]),
    )
    expect(splitCost({ tag: 'proj_all/key_other', amount: 10 }, nested, 'equal')).toEqual(
      new Map([['site', 10]]),
    )
    expect(splitCost({ tag: 'proj_all', amount: 10 }, nested, 'equal')).toEqual(
      new Map([['site', 10]]),
    )
    expect(tagOwner('proj_allx', nested)).toBeUndefined()
  })

  it('divides the rest equally, by percent or by traffic', () => {
    expect(splitCost({ tag: '', amount: 100 }, shares, 'equal')).toEqual(
      new Map([
        ['shop', 50],
        ['app', 50],
      ]),
    )
    expect(splitCost({ tag: 'proj_other', amount: 100 }, shares, 'percent')).toEqual(
      new Map([
        ['shop', 75],
        ['app', 25],
      ]),
    )
    const traffic = new Map([
      ['shop', 900],
      ['app', 100],
    ])
    expect(splitCost({ tag: '', amount: 100 }, shares, 'traffic', traffic)).toEqual(
      new Map([
        ['shop', 90],
        ['app', 10],
      ]),
    )
  })

  it('gives products without a percent an equal part of what the percents leave', () => {
    const three = [
      { projectId: 'a', tags: [], rest: true, percent: 50 },
      { projectId: 'b', tags: [], rest: true, percent: null },
      { projectId: 'c', tags: [], rest: true, percent: null },
    ]
    expect(splitCost({ tag: '', amount: 100 }, three, 'percent')).toEqual(
      new Map([
        ['a', 50],
        ['b', 25],
        ['c', 25],
      ]),
    )
  })

  it('falls back to equal parts without traffic, and leaves the rest when nobody takes it', () => {
    expect(splitCost({ tag: '', amount: 10 }, shares, 'traffic', new Map())).toEqual(
      new Map([
        ['shop', 5],
        ['app', 5],
      ]),
    )
    expect(
      splitCost({ tag: '', amount: 10 }, [shares[2] as (typeof shares)[number]], 'equal').size,
    ).toBe(0)
  })
})

describe('openrouter costs', () => {
  const from = new Date('2026-11-20T00:00:00Z')
  const to = new Date('2026-11-28T00:00:00Z')

  it('merges the endpoints of one model on one day, in cents, inside the window', () => {
    const items = openrouterCosts(
      [
        { date: '2026-11-25', model: 'openai/gpt-5', usage: 0.5 },
        { date: '2026-11-25', model: 'openai/gpt-5', usage: 0.25 },
        { date: '2026-11-25', model: 'anthropic/claude', usage: 0 },
        { date: '2026-11-10', model: 'openai/gpt-5', usage: 9 },
        { date: '2026-11-28', model: 'openai/gpt-5', usage: 9 },
      ],
      'hash_a',
      from,
      to,
    )
    expect(items).toEqual([
      {
        at: new Date('2026-11-25T00:00:00Z'),
        hours: 24,
        tag: 'hash_a',
        lineItem: 'openai/gpt-5',
        amount: 75,
        currency: 'USD',
      },
    ])
  })

  it('reads the day of rows dated with a time, as OpenRouter sends them', () => {
    const items = openrouterCosts(
      [
        { date: '2026-11-25 00:00:00', model: 'openai/gpt-5', usage: 0.5 },
        { date: '2026-11-25 00:00:00', model: 'openai/gpt-5', usage: 0.25 },
      ],
      'hash_a',
      from,
      to,
    )
    expect(items).toHaveLength(1)
    expect(items[0]?.at).toEqual(new Date('2026-11-25T00:00:00Z'))
    expect(items[0]?.amount).toBe(75)
  })

  it('leaves to the account what no key took, never below zero', () => {
    const total = openrouterCosts(
      [
        { date: '2026-11-25', model: 'm1', usage: 1 },
        { date: '2026-11-25', model: 'm2', usage: 0.2 },
      ],
      '',
      from,
      to,
    )
    const perKey = openrouterCosts(
      [
        { date: '2026-11-25', model: 'm1', usage: 0.6 },
        { date: '2026-11-25', model: 'm2', usage: 0.3 },
      ],
      'hash_a',
      from,
      to,
    )
    const rest = openrouterRest(total, perKey)
    expect(rest).toHaveLength(1)
    expect(rest[0]?.lineItem).toBe('m1')
    expect(rest[0]?.tag).toBe('')
    expect(rest[0]?.amount).toBeCloseTo(40)
  })

  it('reads the total, then each key, and yields the rest last', async () => {
    const calls: string[] = []
    const fetcher = async (input: string | URL | Request) => {
      const url = String(input)
      calls.push(url.replace('https://openrouter.ai/api/v1', ''))
      const body = url.includes('/keys')
        ? { data: [{ hash: 'hash_a', name: 'Pagebird' }] }
        : url.includes('api_key_hash=hash_a')
          ? { data: [{ date: '2026-11-25', model: 'm1', usage: 0.6 }] }
          : { data: [{ date: '2026-11-25', model: 'm1', usage: 1 }] }
      return new Response(JSON.stringify(body), { status: 200 })
    }
    const pages = []
    for await (const page of openrouter.costs(
      { key: 'sk-or-v1-test' },
      { fetch: fetcher as typeof fetch },
      from,
      to,
    ))
      pages.push(page)
    expect(calls).toEqual(['/activity', '/keys?offset=0', '/activity?api_key_hash=hash_a'])
    expect(pages.map((p) => p.map((i) => [i.tag, Math.round(i.amount)]))).toEqual([
      [['hash_a', 60]],
      [['', 40]],
    ])
  })
})
