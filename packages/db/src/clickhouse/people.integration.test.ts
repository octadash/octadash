import { personId } from '@octadash/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { customerHash } from './money'
import {
  erasePersonProfiles,
  insertPersonUpdates,
  personProfile,
  personTimeline,
  searchPeople,
} from './people'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000009b1'
const project = '00000000-0000-4000-8000-0000000009b2'
const connection = '00000000-0000-4000-8000-0000000009b3'
const time = (minutesAgo: number) =>
  new Date(Date.now() - minutesAgo * 60_000).toISOString().replace('T', ' ').replace('Z', '')
const TABLES = ['person_updates', 'events', 'errors', 'payments']

describe.skipIf(!chUrl)('person profiles (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const ana = personId(project, 'user-42')
  const hidden = personId(project, 'bia@example.com')
  const row = (person: string, appId: string, minutesAgo: number, set = {}, setOnce = {}) => ({
    org_id: org,
    project_id: project,
    person,
    app_id: appId,
    at: time(minutesAgo),
    first_at: time(minutesAgo),
    set,
    set_once: setOnce,
  })
  const clean = () =>
    Promise.all(
      TABLES.map((t) =>
        client.command({
          query: `ALTER TABLE ${t} DELETE WHERE org_id = '${org}'`,
          clickhouse_settings: { mutations_sync: '1' },
        }),
      ),
    )

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await clean()
    await insertPersonUpdates(client, [
      row(ana, 'user-42', 30, { plan: '"free"', name: '"Ana"' }, { source: '"blog"' }),
      row(ana, 'user-42', 10, { plan: '"pro"' }, { source: '"ads"' }),
      row(hidden, '', 20, { company: '"Acme"' }),
    ])
    const scope = { org_id: org, project_id: project, retention_days: 30 }
    await client.insert({
      table: 'events',
      values: [
        {
          ...scope,
          timestamp: time(9),
          event: 'paid',
          distinct_id: ana,
          properties: JSON.stringify({ $customer: 'cus_1' }),
        },
        { ...scope, timestamp: time(8), event: '$pageview', distinct_id: ana, path: '/plans' },
      ],
      format: 'JSONEachRow',
    })
    await client.insert({
      table: 'errors',
      values: [
        {
          ...scope,
          timestamp: time(7),
          person: 'user-42',
          type: 'TypeError',
          value: 'x is undefined',
        },
      ],
      format: 'JSONEachRow',
    })
    await client.insert({
      table: 'payments',
      values: [
        {
          org_id: org,
          project_id: project,
          connection_id: connection,
          gateway: 'stripe',
          id: 'pi_1',
          status: 'paid',
          amount: 4990,
          currency: 'BRL',
          customer: customerHash(connection, 'cus_1'),
          at: time(10),
          updated_at: time(10),
        },
      ],
      format: 'JSONEachRow',
    })
  })
  afterAll(async () => {
    await clean()
    await client.close()
  })

  it('merges a profile: $set newest wins, $set_once first wins', async () => {
    const profile = await personProfile(client, org, project, 'user-42')
    expect(profile).toMatchObject({
      person: ana,
      appId: 'user-42',
      name: 'Ana',
      properties: { plan: 'pro', name: 'Ana', source: 'blog' },
    })
    // By Octadash's hash too, as the panel links to it.
    expect((await personProfile(client, org, project, ana))?.appId).toBe('user-42')
    expect(await personProfile(client, org, project, 'nobody')).toBeUndefined()
  })

  it('lists people last seen first and finds them by id, hash or property', async () => {
    expect((await searchPeople(client, org, project)).map((p) => p.person)).toEqual([ana, hidden])
    expect((await searchPeople(client, org, project, 'user-4')).map((p) => p.person)).toEqual([ana])
    // An e-mail kept only as its hash is found by the exact e-mail.
    const [found] = await searchPeople(client, org, project, 'bia@example.com')
    expect(found).toMatchObject({ person: hidden, appId: null })
    expect((await searchPeople(client, org, project, 'acme')).map((p) => p.person)).toEqual([
      hidden,
    ])
  })

  it("puts a person's events, errors and payments in one timeline", async () => {
    const timeline = await personTimeline(client, org, project, { hash: ana, appId: 'user-42' })
    expect(timeline.map((i) => i.kind)).toEqual(['error', 'event', 'event', 'payment'])
    expect(timeline.find((i) => i.kind === 'payment')).toMatchObject({
      amount: 4990,
      currency: 'BRL',
    })
  })

  it('deletes every profile of a product', async () => {
    await erasePersonProfiles(client, org, project)
    const wait = async () => {
      for (let i = 0; i < 50; i++) {
        if ((await searchPeople(client, org, project)).length === 0) return true
        await new Promise((r) => setTimeout(r, 100))
      }
      return false
    }
    expect(await wait()).toBe(true)
  })
})
