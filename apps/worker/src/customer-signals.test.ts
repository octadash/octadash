import { describe, expect, it } from 'vitest'
import { checkoutBroken, paidNotSeen, unprofitable } from './customer-signals'

const params = { unseenCustomers: 2, unseenShare: 50 }
const row = (recent: number, recentUnseen: number, before: number, beforeUnseen: number) => ({
  projectId: 'p',
  recent,
  recentUnseen,
  before,
  beforeUnseen,
})

describe('paidNotSeen', () => {
  it('flags new customers not seen in a product that usually sees them', () => {
    expect(paidNotSeen(row(4, 3, 12, 1), params)).toEqual({ unseen: true, share: 75, usual: 8 })
  })

  it('says nothing for a product that never names its customers', () => {
    expect(paidNotSeen(row(4, 4, 12, 12), params).unseen).toBe(false)
  })

  it('needs a usual to compare with and the minimum', () => {
    expect(paidNotSeen(row(4, 3, 2, 0), params).unseen).toBe(false)
    expect(paidNotSeen(row(1, 1, 12, 0), params).unseen).toBe(false)
    expect(paidNotSeen(row(5, 2, 12, 0), params).unseen).toBe(false)
  })

  it('stays open until the share falls under three quarters of the mark', () => {
    expect(paidNotSeen(row(5, 2, 12, 0), params, true).unseen).toBe(true)
    expect(paidNotSeen(row(6, 2, 12, 0), params, true).unseen).toBe(false)
    expect(paidNotSeen(row(3, 0, 12, 0), params, true).unseen).toBe(false)
  })
})

describe('checkoutBroken', () => {
  const rule = { checkoutPeople: 3, salesDrop: 50, usualSales: 3 }

  it('flags errors on the buying path while sales fell', () => {
    expect(checkoutBroken(4, { recent: 1, usual: 6 }, rule)).toEqual({ broken: true, drop: 83 })
  })

  it('needs both: people hit and sales down', () => {
    expect(checkoutBroken(2, { recent: 0, usual: 6 }, rule).broken).toBe(false)
    expect(checkoutBroken(10, { recent: 5, usual: 6 }, rule).broken).toBe(false)
  })

  it('leaves out products that sell too little to compare', () => {
    expect(checkoutBroken(10, { recent: 0, usual: 2 }, rule).broken).toBe(false)
  })

  it('stays open while errors go on and sales stay well under', () => {
    expect(checkoutBroken(1, { recent: 3, usual: 6 }, rule, true).broken).toBe(true)
    expect(checkoutBroken(1, { recent: 4, usual: 6 }, rule, true).broken).toBe(false)
    expect(checkoutBroken(0, { recent: 0, usual: 6 }, rule, true).broken).toBe(false)
  })
})

describe('unprofitable', () => {
  const month = (customer: string, cost: number, revenue: number) => ({
    projectId: 'p',
    customer,
    cost,
    revenue,
  })

  it('lists paying customers who cost more than they pay, the worst first', () => {
    const over = unprofitable(
      [
        month('a', 5000, 2990),
        month('b', 1000, 2990),
        month('c', 9000, 1000),
        // Free users are not this signal.
        month('free', 9000, 0),
        // Under the minimum cost.
        month('tiny', 400, 100),
      ],
      { costShare: 100, minCost: 5 },
      2,
    )
    expect(over.map((m) => m.customer)).toEqual(['c', 'a'])
  })

  it('can warn before costs pass revenue', () => {
    const over = unprofitable([month('b', 2500, 2990)], { costShare: 80, minCost: 5 }, 2)
    expect(over).toHaveLength(1)
  })
})
