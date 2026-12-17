import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * AI cost must never count twice: one call can arrive from OpenRouter
 * Broadcast and from the app, and only `aiCallsOnce` merges them. A query
 * that reads `ai_calls` directly would add both. These are the only reads
 * allowed to: they count paths, list customers or move whole rows, never
 * add up cost or calls.
 */
const DIRECT_READS: Record<string, number> = {
  'ai.ts': 3, // aiCallsOnce itself (rows with and without an id) and aiCallPaths (counts paths)
  'money-health.ts': 1, // which customers the product named, no cost
  'customer-signals.ts': 1, // which new customers the product named, no cost
  'usage-costs.ts': 1, // customer names, no cost
}

describe('AI cost is counted once', () => {
  it('reads ai_calls only through aiCallsOnce', () => {
    const dir = import.meta.dirname
    const found: Record<string, number> = {}
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.ts') || file.includes('.test.')) continue
      const text = readFileSync(join(dir, file), 'utf8')
      const reads = text.match(/FROM\s+ai_calls\b/g)?.length ?? 0
      if (reads > 0) found[file] = reads
    }
    expect(found).toEqual(DIRECT_READS)
  })
})
