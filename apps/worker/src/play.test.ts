import { encryptSecret } from '@octadash/core'
import { accountApps, type PlayFile } from '@octadash/integrations'
import { describe, expect, it } from 'vitest'
import { playConfig, rowsByDay } from './play'

const secret = 'b'.repeat(64)

const file = (packageName: string): PlayFile => ({
  name: `stats/installs/installs_${packageName}_202611_overview.csv`,
  generation: '1',
  updated: '2026-11-30',
  size: 1,
  md5: '',
  kind: 'installs',
  packageName,
  month: '202611',
  dimension: 'overview',
  report: 'installs_overview',
})

const known = (id: string, gone = false) =>
  ({
    connectionId: 'c',
    id,
    orgId: 'o',
    projectId: null,
    name: `Known ${id}`,
    bundleId: id,
    sku: '',
    ongoingRequest: null,
    snapshotRequest: null,
    requestedAt: null,
    requestError: null,
    dataThrough: null,
    importedAt: null,
    seenAt: new Date(),
    goneAt: gone ? new Date() : null,
  }) as const

describe('Google Play worker', () => {
  it('opens the key file, the bucket and the typed packages', () => {
    const row = {
      secrets: JSON.stringify({
        serviceAccount: encryptSecret('{"type":"service_account"}', secret),
        bucket: encryptSecret('pubsite_prod_rev_1', secret),
        packages: encryptSecret('["com.a.b"]', secret),
      }),
    }
    expect(playConfig(row, secret)).toEqual({
      serviceAccount: '{"type":"service_account"}',
      bucket: 'pubsite_prod_rev_1',
      packages: ['com.a.b'],
    })
  })

  it('hashes each day, so an unchanged day is the same hash', () => {
    const a = rowsByDay([
      { date: '2026-11-29', dims: { Country: 'BR' }, metrics: { x: 1 } },
      { date: '2026-11-30', dims: { Country: 'BR' }, metrics: { x: 2 } },
    ])
    const b = rowsByDay([
      { date: '2026-11-29', dims: { Country: 'BR' }, metrics: { x: 1 } },
      { date: '2026-11-30', dims: { Country: 'BR' }, metrics: { x: 3 } },
    ])
    expect(a.get('2026-11-29')?.hash).toBe(b.get('2026-11-29')?.hash)
    expect(a.get('2026-11-30')?.hash).not.toBe(b.get('2026-11-30')?.hash)
    expect(a.get('2026-11-30')?.rows).toHaveLength(1)
  })

  it('lists every app: from the API, the bucket and the panel', () => {
    expect(
      accountApps(
        [{ packageName: 'com.a.listed', displayName: 'Listed' }],
        [file('com.a.files')],
        ['com.a.typed'],
        [known('com.a.old')],
      ),
    ).toEqual([
      { id: 'com.a.files', name: 'com.a.files', bundleId: 'com.a.files', sku: '' },
      { id: 'com.a.listed', name: 'Listed', bundleId: 'com.a.listed', sku: '' },
      { id: 'com.a.typed', name: 'com.a.typed', bundleId: 'com.a.typed', sku: '' },
    ])
  })

  it('keeps the known apps when the Reporting API could not be asked', () => {
    expect(accountApps(null, [], [], [known('com.a.old'), known('com.a.gone', true)])).toEqual([
      { id: 'com.a.old', name: 'Known com.a.old', bundleId: 'com.a.old', sku: '' },
    ])
  })
})
