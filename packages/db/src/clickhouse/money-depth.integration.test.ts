import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { toClickHouseTime } from './events'
import { migrateClickHouse } from './migrate'
import { insertPayments, type PaymentRow } from './money'
import { methodDays, revenueCohorts } from './money-depth'

const chUrl = process.env.CLICKHOUSE_URL
const org = randomUUID()
const project = randomUUID()
const other = randomUUID()
const connection = randomUUID()

const at = (iso: string) => toClickHouseTime(new Date(iso))
let n = 0
const payment = (p: Partial<PaymentRow> & { at: string }): PaymentRow => ({
  org_id: org,
  project_id: project,
  connection_id: connection,
  gateway: 'stripe',
  id: `ch_${++n}`,
  status: 'paid',
  amount: 1000,
  refunded: 0,
  fee: null,
  currency: 'BRL',
  method: 'card',
  customer: '',
  subscription_id: '',
  failure: '',
  updated_at: at('2026-12-01T00:00:00Z'),
  ...p,
  at: at(p.at),
})

describe.skipIf(!chUrl)('money in depth', () => {
  const client = createClickHouse(chUrl ?? '')
  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await insertPayments(client, [
      // Fees per method.
      payment({ at: '2026-11-10T12:00:00Z', method: 'card', amount: 10000, fee: 499 }),
      payment({ at: '2026-11-11T12:00:00Z', method: 'card', amount: 5000, fee: null }),
      payment({ at: '2026-11-11T12:00:00Z', method: 'pix', amount: 2000, fee: 20 }),
      payment({ at: '2026-11-12T12:00:00Z', method: 'boleto', status: 'failed', amount: 3000 }),
      payment({ at: '2026-11-12T12:00:00Z', method: 'pix', status: 'refunded', refunded: 1000 }),
      // Out of the period and of the scope.
      payment({ at: '2026-10-01T12:00:00Z', method: 'card', amount: 99999 }),
      payment({ at: '2026-11-10T12:00:00Z', project_id: other, amount: 99999 }),
      // Cohorts: a is new in September, b in October, old was paying before the window.
      payment({ at: '2026-09-05T12:00:00Z', customer: 'a', amount: 1000 }),
      payment({ at: '2026-10-05T12:00:00Z', customer: 'a', amount: 1000 }),
      payment({ at: '2026-11-05T12:00:00Z', customer: 'a', amount: 2000, refunded: 500 }),
      payment({ at: '2026-10-07T12:00:00Z', customer: 'b', amount: 3000 }),
      payment({ at: '2026-10-08T12:00:00Z', customer: 'b', amount: 100, status: 'failed' }),
      payment({ at: '2026-06-01T12:00:00Z', customer: 'old', amount: 5000 }),
      payment({ at: '2026-10-01T12:00:00Z', customer: 'old', amount: 5000 }),
    ])
  })
  afterAll(async () => {
    await client.close()
  })

  it('adds up paid amounts and fees per method, leaving unknown fees out of the share', async () => {
    const rows = await methodDays(
      client,
      {
        orgId: org,
        projectIds: [project],
        from: new Date('2026-11-01T03:00:00Z'),
        to: new Date('2026-12-01T03:00:00Z'),
      },
      'America/Sao_Paulo',
    )
    const by = (method: string) => {
      const mine = rows.filter((r) => r.method === method)
      return {
        paid: mine.reduce((s, r) => s + r.paid, 0),
        refunded: mine.reduce((s, r) => s + r.refunded, 0),
        fee: mine.reduce((s, r) => s + r.fee, 0),
        count: mine.reduce((s, r) => s + r.count, 0),
        withFee: mine.reduce((s, r) => s + r.withFee, 0),
        paidWithFee: mine.reduce((s, r) => s + r.paidWithFee, 0),
      }
    }
    // The cohort payments of November (card, customer a) count too.
    expect(by('card')).toEqual({
      paid: 17000,
      refunded: 500,
      fee: 499,
      count: 3,
      withFee: 1,
      paidWithFee: 10000,
    })
    expect(by('pix')).toEqual({
      paid: 3000,
      refunded: 1000,
      fee: 20,
      count: 2,
      withFee: 1,
      paidWithFee: 2000,
    })
    expect(by('boleto').count).toBe(0)
  })

  it('follows each month of new customers, never counting an old customer as new', async () => {
    const cells = await revenueCohorts(
      client,
      org,
      [project],
      new Date('2026-09-01T03:00:00Z'),
      'America/Sao_Paulo',
    )
    const cell = (cohort: string, month: string) =>
      cells.find((c) => c.cohort === cohort && c.month === month)
    expect(cell('2026-09', '2026-09')).toMatchObject({ customers: 1, amount: 1000 })
    expect(cell('2026-09', '2026-10')).toMatchObject({ customers: 1, amount: 1000 })
    expect(cell('2026-09', '2026-11')).toMatchObject({ customers: 1, amount: 1500 })
    expect(cell('2026-10', '2026-10')).toMatchObject({ customers: 1, amount: 3000 })
    expect(cell('2026-10', '2026-11')).toBeUndefined()
    expect(cells.some((c) => c.cohort === '2026-06')).toBe(false)
    expect(cells.reduce((s, c) => s + c.amount, 0)).toBe(6500)
  })
})
