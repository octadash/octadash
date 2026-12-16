import { MemoryHeartbeats, MemorySalts, MemorySink } from '@octadash/queue'
import { describe, expect, it } from 'vitest'
import { createApp } from './app'
import { staticResolver } from './keys'
import { personProperties, personRows, RecentPeople } from './people'
import { personId } from './privacy'

const scope = {
  org_id: '00000000-0000-4000-8000-00000000000a',
  project_id: '00000000-0000-4000-8000-0000000000b1',
  source_id: '00000000-0000-4000-8000-0000000000c1',
  visitor_mode: 'daily' as const,
}
const ON = 'f'.repeat(32)
const OFF = 'a'.repeat(32)
const NOW = 1_795_000_000_000

function setup() {
  const sink = new MemorySink()
  const app = createApp({
    sink,
    keys: staticResolver({ [ON]: { ...scope, person_profiles: true }, [OFF]: scope }),
    heartbeats: { resolver: { resolve: async () => null }, store: new MemoryHeartbeats() },
    salts: new MemorySalts(),
    now: () => NOW,
  })
  const people = () => sink.batches.filter((b) => b.kind === 'people').flatMap((b) => b.rows)
  return { app, sink, people }
}

describe('person profiles', () => {
  it('keeps properties without personal data, values as JSON', () => {
    expect(
      personProperties({
        plan: 'pro',
        seats: 3,
        email: 'ana@example.com',
        contact: 'ana@example.com',
        tax_id: '123.456.789-09',
        company: { name: 'Acme' },
      }),
    ).toEqual({ plan: '"pro"', seats: '3', company: '{"name":"Acme"}' })
    expect(personProperties('nope')).toEqual({})
  })

  it('merges a batch per person: $set newest wins, $set_once first wins', () => {
    const at = (s: number) => new Date(NOW + s * 1000)
    const rows = personRows(
      { ...scope, person_profiles: true },
      [
        { distinctId: 'u1', at: at(2), set: { plan: 'pro' }, setOnce: { source: 'ads' } },
        { distinctId: 'u1', at: at(1), set: { plan: 'free' }, setOnce: { source: 'blog' } },
        { distinctId: 'ana@example.com', at: at(1) },
      ],
      new RecentPeople(),
      NOW,
    )
    expect(rows).toHaveLength(2)
    const u1 = rows.find((r) => r.person === personId(scope.project_id, 'u1'))
    expect(u1).toMatchObject({
      app_id: 'u1',
      set: { plan: '"pro"' },
      set_once: { source: '"blog"' },
      first_at: '2026-11-18 11:06:41.000',
      at: '2026-11-18 11:06:42.000',
    })
    // An id that looks like an e-mail is kept only as its hash.
    expect(
      rows.find((r) => r.person === personId(scope.project_id, 'ana@example.com'))?.app_id,
    ).toBe('')
  })

  it('writes a person again only when something changed or an hour went by', () => {
    const recent = new RecentPeople()
    const on = { ...scope, person_profiles: true }
    const seen = [{ distinctId: 'u1', at: new Date(NOW), set: { plan: 'pro' } }]
    expect(personRows(on, seen, recent, NOW)).toHaveLength(1)
    expect(personRows(on, seen, recent, NOW + 1000)).toHaveLength(0)
    expect(
      personRows(on, [{ ...seen[0], set: { plan: 'team' } }] as never, recent, NOW + 2000),
    ).toHaveLength(1)
    expect(personRows(on, seen, recent, NOW + 2 * 60 * 60_000)).toHaveLength(1)
  })

  it('keeps nothing about a person where profiles are off', () => {
    expect(
      personRows(
        scope,
        [{ distinctId: 'u1', at: new Date(NOW), set: { plan: 'pro' } }],
        new RecentPeople(),
        NOW,
      ),
    ).toEqual([])
  })

  it('reads $set from events, PostHog $set and /engage/ where profiles are on', async () => {
    const { app, people } = setup()
    await app.request('/o/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        key: ON,
        events: [{ event: 'signed_up', distinct_id: 'u1', properties: { $set: { plan: 'pro' } } }],
      }),
    })
    await app.request('/batch/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: ON,
        batch: [{ event: '$set', distinct_id: 'u2', properties: { $set: { company: 'Acme' } } }],
      }),
    })
    await app.request('/engage/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ $token: ON, $distinct_id: 'u3', $set: { role: 'admin' } }),
    })
    expect(people().map((r) => (r as { app_id: string }).app_id)).toEqual(['u1', 'u2', 'u3'])

    const off = setup()
    await off.app.request('/o/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        key: OFF,
        events: [{ event: 'signed_up', distinct_id: 'u1', properties: { $set: { plan: 'pro' } } }],
      }),
    })
    expect(off.people()).toEqual([])
  })
})
