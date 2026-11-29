import { describe, expect, it } from 'vitest'
import { MemoryServicesHeard, servicesOf, ValkeyServicesHeard } from './services-heard'
import { createValkey } from './streams'

const ORG = '00000000-0000-4000-8000-0000000000a1'
const PROJECT = '00000000-0000-4000-8000-0000000000a2'

describe('servicesOf', () => {
  it('keeps each service of a batch once and leaves out rows with no name', () => {
    const row = (service: string, project = PROJECT) => ({
      org_id: ORG,
      project_id: project,
      service,
    })
    expect(
      servicesOf([row('api'), row('api'), row(''), row('worker'), row('api', 'other')]),
    ).toEqual([
      { orgId: ORG, projectId: PROJECT, service: 'api' },
      { orgId: ORG, projectId: PROJECT, service: 'worker' },
      { orgId: ORG, projectId: 'other', service: 'api' },
    ])
  })
})

describe('MemoryServicesHeard', () => {
  it('keeps the last arrival of each service and forgets old ones', async () => {
    const store = new MemoryServicesHeard()
    const api = { orgId: ORG, projectId: PROJECT, service: 'api' }
    // A name with the separator in it still comes back whole.
    const odd = { orgId: ORG, projectId: PROJECT, service: 'jobs|nightly' }
    await store.mark([api, odd], new Date('2026-11-20T10:00:00Z'))
    await store.mark([api], new Date('2026-11-28T10:00:00Z'))
    expect(await store.list()).toEqual([
      { ...api, at: new Date('2026-11-28T10:00:00Z') },
      { ...odd, at: new Date('2026-11-20T10:00:00Z') },
    ])
    await store.forget(new Date('2026-11-21T00:00:00Z'))
    expect((await store.list()).map((s) => s.service)).toEqual(['api'])
  })
})

const url = process.env.VALKEY_URL

describe.skipIf(!url)('ValkeyServicesHeard (needs VALKEY_URL)', () => {
  it('writes one field per service and reads it back', async () => {
    const redis = createValkey(url ?? '', { name: 'octadash-test-heard' })
    const store = new ValkeyServicesHeard(redis)
    const project = crypto.randomUUID()
    const api = { orgId: ORG, projectId: project, service: 'api' }
    try {
      await store.mark([api], new Date('2026-11-28T10:00:00Z'))
      await store.mark([api], new Date('2026-11-28T10:01:00Z'))
      await store.mark([], new Date())
      const mine = (await store.list()).filter((s) => s.projectId === project)
      expect(mine).toEqual([{ ...api, at: new Date('2026-11-28T10:01:00Z') }])
    } finally {
      await redis.hdel('octadash:services:heard', `${ORG}|${project}|api`)
      redis.disconnect()
    }
  })
})
