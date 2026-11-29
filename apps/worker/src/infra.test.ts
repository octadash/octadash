import type { InfraResourceRow } from '@octadash/db'
import type { InfraDeploy, InfraResource } from '@octadash/integrations'
import { describe, expect, it } from 'vitest'
import { infraChanges, isDown, isUp } from './infra'

const at = new Date('2026-03-02T12:00:00Z')
const before = new Date('2026-03-02T11:00:00Z')

function resource(over: Partial<InfraResource> = {}): InfraResource {
  return {
    id: 'app-1',
    kind: 'app',
    name: 'web',
    group: 'Shop / production',
    status: 'running:healthy',
    state: 'running',
    health: 'healthy',
    restarts: 0,
    lastRestartAt: null,
    lastRestartReason: null,
    gaveUp: false,
    url: 'https://shop.example.com',
    link: 'https://paas.example.com/app-1',
    ...over,
  }
}

function row(over: Partial<InfraResourceRow> = {}): InfraResourceRow {
  const r = resource()
  return {
    connectionId: 'conn-1',
    id: r.id,
    orgId: 'org-1',
    projectId: 'product-1',
    kind: r.kind,
    name: r.name,
    group: r.group,
    status: r.status,
    state: r.state,
    health: r.health,
    stateSince: before,
    restarts: 0,
    lastRestartAt: null,
    lastRestartReason: null,
    gaveUp: false,
    url: r.url,
    link: r.link,
    deploying: null,
    seenAt: before,
    goneAt: null,
    ...over,
  }
}

const deploy = (over: Partial<InfraDeploy> = {}): InfraDeploy => ({
  id: 'dep-1',
  resourceId: 'app-1',
  status: 'running',
  commit: 'abc1234',
  message: 'Fix checkout',
  restartOnly: false,
  rollback: false,
  startedAt: before,
  finishedAt: null,
  link: null,
  ...over,
})

describe('isDown and isUp', () => {
  it('reads the state and the health check', () => {
    expect(isUp({ state: 'running', health: 'healthy' })).toBe(true)
    expect(isUp({ state: 'running', health: 'unknown' })).toBe(true)
    expect(isDown({ state: 'running', health: 'unhealthy' })).toBe(true)
    expect(isDown({ state: 'stopped', health: 'unknown' })).toBe(true)
    expect(isDown({ state: 'degraded', health: 'unknown' })).toBe(true)
    expect(isDown({ state: 'starting', health: 'unknown' })).toBe(false)
    expect(isUp({ state: 'unknown', health: 'unknown' })).toBe(false)
  })
})

describe('infraChanges', () => {
  it('records the first read as it is, without events', () => {
    const c = infraChanges([], [resource()], [], at, true)
    expect(c.resources).toHaveLength(1)
    expect(c.resources[0]?.stateSince).toEqual(at)
    expect(c.events).toEqual([])
    expect(c.wentDown).toEqual([])
  })

  it('tells a new resource after the first read', () => {
    const c = infraChanges([], [resource()], [], at, false)
    expect(c.events.map((e) => e.kind)).toEqual(['added'])
  })

  it('writes nothing when nothing moved', () => {
    const c = infraChanges([row()], [resource()], [], at, false)
    expect(c.resources).toEqual([])
    expect(c.events).toEqual([])
  })

  it('sees a container that went down while no deploy ran', () => {
    const down = resource({ status: 'exited:unhealthy', state: 'stopped', health: 'unhealthy' })
    const c = infraChanges([row()], [down], [], at, false)
    expect(c.wentDown.map((r) => r.id)).toEqual(['app-1'])
    expect(c.resources[0]?.stateSince).toEqual(at)
    expect(c.events.map((e) => e.kind)).toEqual(['state'])
    expect(c.events[0]?.projectId).toBe('product-1')
  })

  it('does not call down a container stopped by a deploy', () => {
    const down = resource({ status: 'exited', state: 'stopped', health: 'unknown' })
    const c = infraChanges([row()], [down], [deploy()], at, false)
    expect(c.wentDown).toEqual([])
    expect(c.resources[0]?.deploying).toBe('dep-1')
    expect(c.events[0]?.data).toMatchObject({ deploy: 'dep-1' })
  })

  it('does not call down a container whose deploy just ended', () => {
    const down = resource({ status: 'exited', state: 'stopped', health: 'unknown' })
    const c = infraChanges([row({ deploying: 'dep-1' })], [down], [], at, false)
    expect(c.wentDown).toEqual([])
    expect(c.deployEnded).toEqual(['app-1'])
  })

  it('counts only restarts that grew', () => {
    const restarted = resource({
      restarts: 3,
      lastRestartAt: new Date('2026-03-02T11:59:00Z'),
      lastRestartReason: 'crash',
    })
    const c = infraChanges([row({ restarts: 1 })], [restarted], [], at, false)
    expect(c.restarted).toEqual([{ resource: restarted, count: 2 }])
    const event = c.events.find((e) => e.kind === 'restart')
    expect(event?.data).toEqual({ count: 2, total: 3, reason: 'crash' })
    expect(event?.at).toEqual(new Date('2026-03-02T11:59:00Z'))

    // A deploy resets the platform's count: no restart.
    const reset = infraChanges([row({ restarts: 4 })], [resource()], [], at, false)
    expect(reset.restarted).toEqual([])
    expect(reset.resources).toHaveLength(1)
  })

  it('keeps the state time when only other fields moved', () => {
    const c = infraChanges([row()], [resource({ name: 'web-renamed' })], [], at, false)
    expect(c.resources[0]?.stateSince).toEqual(before)
    expect(c.events).toEqual([])
  })

  it('marks what the platform stopped listing, once', () => {
    const c = infraChanges([row()], [], [], at, false)
    expect(c.gone).toEqual(['app-1'])
    expect(c.events.map((e) => e.kind)).toEqual(['removed'])
    const again = infraChanges([row({ goneAt: before })], [], [], at, false)
    expect(again.gone).toEqual([])
    expect(again.events).toEqual([])
  })

  it('brings back a resource that came back, without calling it down', () => {
    const c = infraChanges([row({ goneAt: before })], [resource()], [], at, false)
    expect(c.resources).toHaveLength(1)
    expect(c.resources[0]?.stateSince).toEqual(at)
    expect(c.events.map((e) => e.kind)).toEqual(['state'])
    expect(c.wentDown).toEqual([])
  })
})
