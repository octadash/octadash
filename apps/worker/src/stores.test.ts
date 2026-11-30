import { encryptSecret } from '@octadash/core'
import { describe, expect, it } from 'vitest'
import { storeConfig, storeRows } from './stores'

const secret = 'a'.repeat(64)

describe('stores', () => {
  it('opens the key it was given', () => {
    const row = {
      secrets: JSON.stringify({
        issuerId: encryptSecret('issuer', secret),
        keyId: encryptSecret('KEY123', secret),
        privateKey: encryptSecret('-----BEGIN PRIVATE KEY-----', secret),
      }),
    }
    expect(storeConfig(row, secret)).toEqual({
      issuerId: 'issuer',
      keyId: 'KEY123',
      privateKey: '-----BEGIN PRIVATE KEY-----',
    })
  })

  it('numbers the rows of a file so reading it again replaces them', () => {
    const base = {
      orgId: 'org',
      connectionId: 'conn',
      appId: '123',
      report: 'App Crashes',
      category: 'APP_USAGE',
      instance: 'inst',
      processingDate: '2026-11-30',
      at: new Date('2026-11-30T12:00:00Z'),
    }
    const rows = storeRows(
      base,
      [
        { date: '2026-11-29', dims: { 'App Version': '1.0' }, metrics: { Crashes: 2 } },
        { date: '2026-11-28', dims: { 'App Version': '1.1' }, metrics: { Crashes: 1 } },
      ],
      10,
    )
    expect(rows.map((r) => [r.row, r.date, r.imported_at])).toEqual([
      [10, '2026-11-29', '2026-11-30 12:00:00.000'],
      [11, '2026-11-28', '2026-11-30 12:00:00.000'],
    ])
    expect(rows[0]).toMatchObject({ app_id: '123', report: 'App Crashes', instance: 'inst' })
  })
})
