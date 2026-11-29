import { describe, expect, it } from 'vitest'
import {
  type CoolifyPlace,
  coolify,
  coolifyBase,
  coolifyDeploy,
  coolifyResource,
  coolifyStatus,
} from './coolify'

const places = new Map<number, CoolifyPlace>([
  [4, { project: 'Shop', projectUuid: 'p1', environment: 'production', environmentUuid: 'e1' }],
  [5, { project: 'Shop', projectUuid: 'p1', environment: 'staging', environmentUuid: 'e2' }],
])

describe('coolify', () => {
  it('reads the base address however it was pasted', () => {
    expect(coolifyBase('https://coolify.example.com/')).toBe('https://coolify.example.com')
    expect(coolifyBase(' https://coolify.example.com/api/v1 ')).toBe('https://coolify.example.com')
  })

  it('splits the status words into a state and a health check', () => {
    expect(coolifyStatus('running:healthy')).toEqual({ state: 'running', health: 'healthy' })
    expect(coolifyStatus('running:unknown')).toEqual({ state: 'running', health: 'unknown' })
    expect(coolifyStatus('exited:unhealthy')).toEqual({ state: 'stopped', health: 'unhealthy' })
    expect(coolifyStatus('exited')).toEqual({ state: 'stopped', health: 'unknown' })
    expect(coolifyStatus('degraded:unhealthy')).toEqual({ state: 'degraded', health: 'unhealthy' })
    expect(coolifyStatus('restarting:unknown').state).toBe('restarting')
    expect(coolifyStatus('starting').state).toBe('starting')
    expect(coolifyStatus('').state).toBe('unknown')
  })

  it('keeps only what it shows of a resource, never its secrets', () => {
    const r = coolifyResource(
      {
        uuid: 'db1',
        name: 'shop/postgres',
        type: 'standalone-postgresql',
        status: 'running:healthy',
        environment_id: 4,
        restart_count: 2,
        last_restart_at: '2026-11-20T10:00:00.000000Z',
        last_restart_type: 'crash',
        restart_limit_reached: false,
        // What a read:sensitive token also returns.
        ...({ postgres_password: 'secret', internal_db_url: 'postgres://u:secret@db' } as object),
      },
      'https://coolify.example.com',
      places,
    )
    expect(r).toEqual({
      id: 'db1',
      kind: 'database',
      name: 'shop/postgres',
      group: 'Shop',
      status: 'running:healthy',
      state: 'running',
      health: 'healthy',
      restarts: 2,
      lastRestartAt: new Date('2026-11-20T10:00:00Z'),
      lastRestartReason: 'crash',
      gaveUp: false,
      url: null,
      link: 'https://coolify.example.com/project/p1/environment/e1/database/db1',
    })
    expect(JSON.stringify(r)).not.toContain('secret')
  })

  it('names the environment when it is not production and takes the first address', () => {
    const r = coolifyResource(
      {
        uuid: 'a1',
        name: 'shop/web',
        type: 'application',
        status: 'running:unknown',
        environment_id: 5,
        fqdn: 'https://shop.example.com,https://www.shop.example.com',
      },
      'https://c.example.com',
      places,
    )
    expect(r.group).toBe('Shop › staging')
    expect(r.url).toBe('https://shop.example.com')
    expect(r.link).toBe('https://c.example.com/project/p1/environment/e2/application/a1')
    expect(r.restarts).toBe(0)
  })

  it('reads a deploy, the app from its link', () => {
    const d = coolifyDeploy(
      {
        deployment_uuid: 'd1',
        status: 'finished',
        commit: 'abc1234def',
        commit_message: 'Fix the cart\n\nLonger text',
        created_at: '2026-11-20T10:00:00.000000Z',
        updated_at: '2026-11-20T10:01:05.000000Z',
        finished_at: '2026-11-20T10:01:04.000000Z',
        deployment_url: '/project/p1/environment/e1/application/a1/deployment/d1',
      },
      'https://c.example.com',
    )
    expect(d).toMatchObject({
      id: 'd1',
      resourceId: 'a1',
      status: 'finished',
      commit: 'abc1234def',
      message: 'Fix the cart',
      finishedAt: new Date('2026-11-20T10:01:04Z'),
      link: 'https://c.example.com/project/p1/environment/e1/application/a1/deployment/d1',
    })
    const running = coolifyDeploy(
      {
        deployment_uuid: 'd2',
        status: 'in_progress',
        commit: 'HEAD',
        created_at: '2026-11-20T10:00:00Z',
        deployment_url: '/project/p1/environment/e1/application/a1/deployment/d2',
      },
      'https://c.example.com',
    )
    expect(running).toMatchObject({ status: 'running', commit: '', finishedAt: null })
    expect(coolifyDeploy({ deployment_uuid: 'x', status: 'failed' }, '')).toBeNull()
    // Read from an app's own list: the app is known even without a link.
    expect(
      coolifyDeploy(
        { deployment_uuid: 'x', status: 'failed', created_at: '2026-11-20T10:00:00Z' },
        '',
        'app-1',
      ),
    ).toMatchObject({ resourceId: 'app-1', status: 'failed', link: null })
  })

  it('checks the token and says when it is refused', async () => {
    const ok = await coolify.check(
      { url: 'https://c.example.com', key: 'k' },
      {
        fetch: (async (url: string) =>
          String(url).endsWith('/version')
            ? new Response('4.7.10')
            : new Response('[]', { headers: { 'content-type': 'application/json' } })) as never,
      },
    )
    expect(ok).toEqual({ ok: true, message: 'Coolify 4.7.10' })
    const refused = await coolify.check(
      { url: 'https://c.example.com', key: 'bad' },
      {
        fetch: (async () =>
          new Response(JSON.stringify({ message: 'Unauthenticated.' }), { status: 401 })) as never,
      },
    )
    expect(refused).toEqual({ ok: false })
  })
})
