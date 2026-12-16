import { describe, expect, it } from 'vitest'
import { type DeployHealthIncident, deployHealth } from './deploy-health'
import type { DeployRow } from './deploys'

const H = 3_600_000
const DAY = 24 * H
const from = new Date('2026-12-01T00:00:00Z')
const to = new Date('2026-12-15T00:00:00Z')
const at = (hours: number) => new Date(from.getTime() + hours * H)

let n = 0
function deploy(hours: number, extra: Partial<DeployRow> = {}): DeployRow {
  n += 1
  return {
    id: `d${n}`,
    orgId: 'org',
    projectId: 'shop',
    source: 'github',
    name: 'acme/shop',
    environment: 'production',
    status: 'finished',
    version: '',
    commit: `c${n}`,
    message: '',
    author: '',
    url: null,
    rollback: false,
    startedAt: at(hours - 0.1),
    finishedAt: at(hours),
    ...extra,
  }
}

const emergency = (hours: number, extra: Partial<DeployHealthIncident> = {}) => ({
  id: `i${hours}`,
  projectId: 'shop',
  kind: 'monitor_down',
  level: 'emergency',
  startedAt: at(hours),
  ...extra,
})

describe('deployHealth', () => {
  it('counts deploys per week, failures and the time until one worked', () => {
    const [product] = deployHealth(
      [
        deploy(1),
        deploy(10, { status: 'failed' }),
        deploy(13),
        deploy(30, { status: 'failed' }),
        deploy(31, { status: 'failed' }),
        deploy(35),
        deploy(200, { status: 'failed' }),
      ],
      [],
      { from, to },
    )
    expect(product).toMatchObject({
      projectId: 'shop',
      deploys: 7,
      finished: 3,
      failed: 4,
      perWeek: 3.5,
      unrecovered: 1,
    })
    expect(product?.failureRate).toBeCloseTo(4 / 7)
    // 3 h, 5 h and 4 h: the middle one.
    expect(product?.recoveryMs).toBe(4 * H)
  })

  it('leaves out previews, deploys still running and other periods, but reads history', () => {
    const result = deployHealth(
      [
        deploy(-48, { commit: 'old' }),
        deploy(5, { environment: 'Preview – shop' }),
        deploy(6, { status: 'running', finishedAt: null }),
        deploy(400),
      ],
      [],
      { from, to },
    )
    expect(result).toEqual([])
  })

  it('finds rollbacks: marked by the platform, or an older version live again', () => {
    const [product] = deployHealth(
      [
        deploy(-30, { commit: 'aaa' }),
        deploy(2, { commit: 'bbb' }),
        // The same commit again is a redeploy, not a rollback.
        deploy(3, { commit: 'bbb' }),
        deploy(4, { commit: 'aaa' }),
        deploy(6, { source: 'coolify', name: 'shop-web', rollback: true }),
      ],
      [],
      { from, to },
    )
    expect(product?.rollbacks).toBe(2)
    expect(product?.targets.map((t) => [t.source, t.name, t.rollbacks])).toEqual([
      ['github', 'acme/shop', 1],
      ['coolify', 'shop-web', 1],
    ])
  })

  it('marks a deploy followed by an emergency within 2 hours, the latest deploy before it', () => {
    const [product] = deployHealth(
      [deploy(10), deploy(10.5), deploy(50), deploy(100)],
      [
        emergency(11),
        // Over 2 hours later: not counted.
        emergency(53),
        // A signal, a failed deploy and another product are not emergencies after a deploy.
        emergency(100.5, { level: 'signal' }),
        emergency(100.6, { kind: 'deploy_failed' }),
        emergency(100.7, { projectId: 'blog' }),
      ],
      { from, to },
    )
    expect(product?.followedByEmergency).toBe(1)
    expect(product?.emergencies).toEqual([
      {
        deployId: expect.any(String),
        name: 'acme/shop',
        at: at(10.5),
        incidentId: 'i11',
        kind: 'monitor_down',
        afterMs: 0.5 * H,
      },
    ])
  })

  it('keeps products apart and orders them by deploys', () => {
    const result = deployHealth(
      [deploy(1, { projectId: 'blog' }), deploy(2), deploy(3), deploy(14 * 24 - 1)],
      [],
      { from, to: new Date(from.getTime() + 14 * DAY) },
    )
    expect(result.map((p) => [p.projectId, p.deploys])).toEqual([
      ['shop', 3],
      ['blog', 1],
    ])
    expect(result[0]?.lastAt).toEqual(at(14 * 24 - 1))
  })
})
