import { createLogger } from '@octadash/core'
import { loadCostsWith } from '@octadash/costs/load'
import {
  createClickHouse,
  createDb,
  createProject,
  migrateToLatest,
  saveExpense,
  setCostBudget,
} from '@octadash/db'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAlerts } from './alerts'

const pgUrl = process.env.DATABASE_URL
const chUrl = process.env.CLICKHOUSE_URL

describe.skipIf(!pgUrl || !chUrl)('budgets (needs DATABASE_URL and CLICKHOUSE_URL)', () => {
  const { db, pool } = createDb(pgUrl ?? '', { max: 2 })
  const clickhouse = createClickHouse(chUrl ?? 'http://localhost:8123/octadash')
  const org = crypto.randomUUID()
  const alerts = createAlerts({
    db,
    clickhouse,
    boss: { send: async () => null } as unknown as PgBoss,
    secret: 'x'.repeat(32),
    panelUrl: 'http://localhost',
    log: createLogger('test', 'silent'),
  })
  const incidents = () =>
    db
      .selectFrom('incident')
      .select(['dedupe_key', 'level', 'resolved_at', 'notified_resolve_at', 'data'])
      .where('org_id', '=', org)
      .where('kind', '=', 'cost_budget')
      .orderBy('started_at')
      .execute()

  beforeAll(() => migrateToLatest(db))
  afterAll(async () => {
    await db.deleteFrom('expense').where('org_id', '=', org).execute()
    await db.deleteFrom('cost_budget').where('org_id', '=', org).execute()
    await db.deleteFrom('incident').where('org_id', '=', org).execute()
    await clickhouse.close()
    await pool.end()
  })

  it('warns near the budget, then over it, with the numbers of the Costs page', async () => {
    const shop = await createProject(db, org, { name: 'Shop' })
    const today = new Date().toISOString().slice(0, 10)
    await saveExpense(db, org, {
      description: 'Servers',
      vendor: 'Host',
      category: 'infra',
      tag: '',
      amount: 12_345,
      currency: 'USD',
      kind: 'once',
      boughtOn: today,
      firstPaymentOn: today,
      installments: 1,
      every: 'month',
      endsOn: null,
      coversMonths: null,
      owner: 'products',
      split: 'equal',
      shares: [{ projectId: shop.id, percent: null }],
    })
    // A budget far above: nothing to say.
    await setCostBudget(db, org, shop.id, { amount: 100_000_000, warn: 80 })
    await alerts.checkBudgets()
    expect(await incidents()).toHaveLength(0)

    const costs = await loadCostsWith(
      { db, clickhouse },
      org,
      [shop.id],
      { period: { id: 'month' } },
      new Date(),
      { summary: true },
    )
    const forecast = costs.byProduct[0]?.budgetLine?.forecast ?? 0
    expect(forecast).toBeGreaterThan(0)

    // The forecast at 90% of the budget: near.
    await setCostBudget(db, org, shop.id, { amount: Math.ceil(forecast / 0.9), warn: 80 })
    await alerts.checkBudgets()
    let rows = await incidents()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ level: 'signal', resolved_at: null })
    expect(rows[0]?.dedupe_key).toMatch(/:near$/)
    expect(rows[0]?.data).toMatchObject({ stage: 'near', forecast: Math.round(forecast), warn: 80 })

    // Under the forecast: over, and near gives way quietly.
    await setCostBudget(db, org, shop.id, { amount: Math.floor(forecast / 2), warn: 80 })
    await alerts.checkBudgets()
    rows = await incidents()
    expect(rows).toHaveLength(2)
    expect(rows[0]?.resolved_at).not.toBeNull()
    expect(rows[0]?.notified_resolve_at).not.toBeNull()
    expect(rows[1]?.dedupe_key).toMatch(/:over$/)
    expect(rows[1]).toMatchObject({ resolved_at: null })
    expect(rows[1]?.data).toMatchObject({ stage: 'over', currency: 'USD', spent: 12_345 })

    // Checking again changes nothing.
    await alerts.checkBudgets()
    expect(await incidents()).toHaveLength(2)

    // The budget raised: over ends, with its message.
    await setCostBudget(db, org, shop.id, { amount: 100_000_000, warn: 80 })
    await alerts.checkBudgets()
    rows = await incidents()
    expect(rows[1]?.resolved_at).not.toBeNull()
    expect(rows[1]?.notified_resolve_at).toBeNull()
  })
})
