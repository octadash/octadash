import type { ExplainEvidence } from '@octadash/integrations'

/** Around the moment it opened: what the explanation reads of logs, requests and errors. */
export const EVIDENCE_BEFORE_MS = 30 * 60_000
export const EVIDENCE_AFTER_MS = 15 * 60_000
/** How far back deploys count. */
export const DEPLOYS_BEFORE_MS = 6 * 60 * 60_000

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Keys of an emergency's saved data that hold nothing the model can use, or a person's name. */
// The runbook goes on its own, whole and current (see gatherEvidence).
const DROP = new Set(['checked', 'by', 'owner', 'email', 'userId', 'user_id', 'runbook'])

/**
 * An emergency's saved data, made short: long text cut, long lists shortened,
 * nested objects kept three levels deep. Nothing is invented; some is left out.
 */
export function trimData(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return cut(value, 400)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => trimData(v, depth + 1))
  if (typeof value === 'object' && value) {
    if (depth >= 3) return '…'
    const out: Record<string, unknown> = {}
    for (const [key, v] of Object.entries(value).slice(0, 30)) {
      if (DROP.has(key)) continue
      out[key] = trimData(v, depth + 1)
    }
    return out
  }
  return undefined
}

interface Check {
  at: Date
  up: boolean
  statusCode: number | null
  error: string
}

/** The checks of the monitor around it: how many, how many failed, and why. */
export function summarizeChecks(checks: Check[]): ExplainEvidence['uptime'] {
  if (checks.length === 0) return null
  const failed = checks.filter((c) => !c.up)
  const reasons = new Map<string, number>()
  for (const c of failed) {
    const reason = c.error || (c.statusCode ? `HTTP ${c.statusCode}` : 'failed')
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
  }
  return {
    checks: checks.length,
    failed: failed.length,
    firstFailure: failed[0]?.at.toISOString() ?? null,
    reasons: [...reasons]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([reason, count]) => ({ reason: cut(reason, 200), count })),
    diagnosis: null,
  }
}

/** Requests worth reading: those that failed first, then the slowest. */
export function pickRequests<
  T extends { name: string; service: string; count: number; errors: number; p95Ms: number },
>(endpoints: T[], limit = 10): ExplainEvidence['requests'] {
  return [...endpoints]
    .sort((a, b) => b.errors - a.errors || b.p95Ms - a.p95Ms)
    .slice(0, limit)
    .map((e) => ({
      name: cut(e.name, 200),
      service: e.service,
      count: e.count,
      errors: e.errors,
      p95Ms: Math.round(e.p95Ms),
    }))
}

export { cut as cutText }
