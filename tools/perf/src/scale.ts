/**
 * How much history the seed makes. `full` is the size a busy install reaches
 * (10 products, 90 days, tens of millions of rows); `ci` keeps the same shape
 * at a tenth of the volume so the CI job stays a few minutes long.
 */
export interface Scale {
  products: number
  days: number
  events: number
  errors: number
  issuesPerProduct: number
  incidentsPerProduct: number
  logs: number
  spans: number
  metrics: number
  aiCalls: number
  /** One check per monitor this often (3 monitors per product). */
  uptimeEverySeconds: number
  payments: number
  subscriptions: number
  emails: number
  /** Days of history imported from another tool, before the seed's own days. */
  importedDays: number
  /** Deploys per product per day. */
  deploysPerDay: number
}

export const SCALES = {
  ci: {
    products: 10,
    days: 90,
    events: 2_000_000,
    errors: 200_000,
    issuesPerProduct: 200,
    incidentsPerProduct: 60,
    logs: 1_000_000,
    spans: 500_000,
    metrics: 200_000,
    aiCalls: 30_000,
    uptimeEverySeconds: 600,
    payments: 100_000,
    subscriptions: 10_000,
    emails: 200_000,
    importedDays: 365,
    deploysPerDay: 3,
  },
  full: {
    products: 10,
    days: 90,
    events: 20_000_000,
    errors: 2_000_000,
    issuesPerProduct: 2_000,
    incidentsPerProduct: 300,
    logs: 10_000_000,
    spans: 5_000_000,
    metrics: 2_000_000,
    aiCalls: 300_000,
    uptimeEverySeconds: 60,
    payments: 1_000_000,
    subscriptions: 100_000,
    emails: 2_000_000,
    importedDays: 730,
    deploysPerDay: 6,
  },
} satisfies Record<string, Scale>

export type ScaleName = keyof typeof SCALES

/** The owner the seed creates; the bench signs in with it. Only for a test install. */
export const SEED = {
  email: 'perf-owner@example.com',
  password: 'perf-owner-password-1',
}

/** 100 slots, product i filling a share of about 1/(i+1); 1-based, as ClickHouse arrays are. */
export function zipfSlots(count: number): number[] {
  const weights = Array.from({ length: count }, (_, i) => 1 / (i + 1))
  const total = weights.reduce((a, b) => a + b, 0)
  const slots: number[] = []
  for (const [i, weight] of weights.entries()) {
    const n = Math.max(1, Math.round((weight / total) * 100))
    for (let k = 0; k < n && slots.length < 100; k++) slots.push(i + 1)
  }
  while (slots.length < 100) slots.push(1)
  return slots
}
