/** One case as measured: times in milliseconds, work per load. */
export interface Measure {
  name: string
  p50: number
  p95: number
  /** Rows ClickHouse read for one load. */
  rows: number
  /** Queries the panel sent to ClickHouse for one load. */
  queries: number
}

/** The most a case may take before the bench fails. */
export interface Budget {
  p95Ms: number
  rows: number
  /** ClickHouse queries per load: one more is a query added on purpose, or a loop. */
  queries?: number
}

/** Budgets per scale of the seed, per case name. */
export type Budgets = Record<string, Record<string, Budget>>

export interface Result extends Measure {
  budget: Budget | undefined
  /** Work over budget (rows, queries) or no budget at all: empty when within it. */
  over: string[]
  /** Time over budget. Kept apart because time depends on the machine, and work does not. */
  slow: string[]
}

/** The p-th percentile, nearest rank. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil((p / 100) * sorted.length)
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0
}

/**
 * A budget from a run, with headroom. Rows read move a little between seeds
 * (random ids, the time of day), so they get half more and never under 100,000:
 * a real regression, a query off its sort key or reading months it does not
 * show, reads several times more. Time changes with the machine and what else
 * runs on it, so it gets three times, and never under half a second.
 */
export function budgetFor(measure: Measure): Budget {
  return {
    p95Ms: Math.max(500, Math.ceil((measure.p95 * 3) / 100) * 100),
    rows: Math.max(100_000, Math.ceil((measure.rows * 1.5) / 1000) * 1000),
    queries: measure.queries,
  }
}

export function check(measures: Measure[], budgets: Record<string, Budget>): Result[] {
  return measures.map((measure) => {
    const budget = budgets[measure.name]
    const over: string[] = []
    const slow: string[] = []
    if (!budget) over.push('no budget: run with --update')
    else {
      if (measure.rows > budget.rows) over.push(`rows ${measure.rows} > ${budget.rows}`)
      if (budget.queries !== undefined && measure.queries > budget.queries) {
        over.push(`queries ${measure.queries} > ${budget.queries}`)
      }
      if (measure.p95 > budget.p95Ms)
        slow.push(`p95 ${Math.round(measure.p95)} > ${budget.p95Ms} ms`)
    }
    return { ...measure, budget, over, slow }
  })
}

/** The results as a Markdown table, for the CI summary and the PR. */
export function table(results: Result[]): string {
  const ms = (n: number) => `${Math.round(n).toLocaleString('en')} ms`
  const lines = [
    '| Case | p50 | p95 | Budget p95 | ClickHouse queries | Rows read | Budget rows | |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    ...results.map((r) => {
      const problems = [...r.over, ...r.slow]
      return `| ${r.name} | ${ms(r.p50)} | ${ms(r.p95)} | ${r.budget ? ms(r.budget.p95Ms) : '-'} | ${r.queries} | ${r.rows.toLocaleString('en')} | ${r.budget ? r.budget.rows.toLocaleString('en') : '-'} | ${problems.length > 0 ? `over: ${problems.join(', ')}` : 'ok'} |`
    }),
  ]
  return lines.join('\n')
}
