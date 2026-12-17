import {
  type DropRule,
  type IngestRules,
  patternId,
  type RuleKind,
  ruleMatches,
} from '@octadash/db'

/**
 * A source's sampling and drop rules, applied after the items are read and
 * before they are queued. What is left out is returned as counts, so the
 * caller leaves a `dropped:` row for each reason: nothing goes missing
 * silently.
 */

export interface Filtered<T> {
  kept: T[]
  dropped: number
  sampled: number
}

/** Logs at warn (severity 13) and above are never sampled. */
const WARN = 13

/** A stable share in [0, 1) from a hex trace id, so every span and line of a trace agrees. */
export function traceShare(traceId: string): number | null {
  const hex = traceId.replace(/[^0-9a-f]/gi, '').slice(-8)
  if (hex.length < 8 || /^0+$/.test(hex)) return null
  return Number.parseInt(hex, 16) / 2 ** 32
}

function keepShare(share: number | undefined, traceId: string, random: () => number): boolean {
  if (share === undefined) return true
  return (traceShare(traceId) ?? random()) < share
}

function dropped(rules: DropRule[], value: (field: string) => string): boolean {
  return rules.some((rule) => ruleMatches(rule, value(rule.field)))
}

export function applyRules<T extends object>(
  rules: IngestRules | undefined,
  kind: RuleKind,
  rows: T[],
  random: () => number = Math.random,
): Filtered<T> {
  const drop = (rules?.drop ?? []).filter((r) => r.kind === kind)
  const share =
    kind === 'logs' ? rules?.logSample : kind === 'spans' ? rules?.spanSample : undefined
  if (!drop.length && share === undefined) return { kept: rows, dropped: 0, sampled: 0 }
  const kept: T[] = []
  let droppedCount = 0
  let sampled = 0
  for (const item of rows) {
    const row = item as Record<string, unknown>
    // A line's pattern is worked out only when a rule asks for it.
    const value = (field: string) =>
      kind === 'logs' && field === 'pattern'
        ? patternId(String(row.body ?? ''))
        : String(row[field] ?? '')
    if (drop.length && dropped(drop, value)) {
      droppedCount++
      continue
    }
    const always =
      (kind === 'logs' && Number(row.severity_number ?? 0) >= WARN) ||
      (kind === 'spans' && row.status_code === 'error')
    if (!always && !keepShare(share, String(row.trace_id ?? ''), random)) {
      sampled++
      continue
    }
    kept.push(item)
  }
  return { kept, dropped: droppedCount, sampled }
}
