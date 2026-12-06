/**
 * What a source's items lose before they are stored, set per source. Every
 * item left out is counted (a `dropped:` row with reason `sampled` or
 * `drop_rule`), never silent. Events are never sampled: visitors, sign-ups and
 * money would stop adding up; they only have drop rules.
 */

export const RULE_KINDS = ['events', 'logs', 'spans'] as const
export type RuleKind = (typeof RULE_KINDS)[number]

/** The fields a drop rule can match, per kind. */
export const RULE_FIELDS = {
  events: ['event', 'path', 'host'],
  logs: ['level', 'service', 'body'],
  spans: ['name', 'service'],
} as const satisfies Record<RuleKind, readonly string[]>

export const RULE_OPS = ['equals', 'starts_with', 'contains'] as const
export type RuleOp = (typeof RULE_OPS)[number]

export interface DropRule {
  kind: RuleKind
  field: string
  op: RuleOp
  value: string
}

export interface IngestRules {
  /**
   * Share of logs kept below warn, 0 to 1 (absent: all). Warn, error and
   * fatal are always kept; lines of one trace are kept or left together.
   */
  logSample?: number
  /** Share of traces kept, 0 to 1, by trace id so a trace stays whole; spans with an error always stay. */
  spanSample?: number
  /** Items that never stay. */
  drop?: DropRule[]
}

export const MAX_DROP_RULES = 50

/** Rules from anything (a form, the database, an AI tool), keeping only what is valid. */
export function cleanRules(value: unknown): IngestRules {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const share = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1
      ? Math.round(v * 10_000) / 10_000
      : undefined
  const rules: IngestRules = {}
  const logSample = share(raw.logSample)
  const spanSample = share(raw.spanSample)
  if (logSample !== undefined) rules.logSample = logSample
  if (spanSample !== undefined) rules.spanSample = spanSample
  const drop = (Array.isArray(raw.drop) ? raw.drop : [])
    .map((r) => (typeof r === 'object' && r !== null ? (r as Record<string, unknown>) : {}))
    .filter(
      (r) =>
        (RULE_KINDS as readonly unknown[]).includes(r.kind) &&
        (RULE_FIELDS[r.kind as RuleKind] as readonly unknown[]).includes(r.field) &&
        (RULE_OPS as readonly unknown[]).includes(r.op) &&
        typeof r.value === 'string' &&
        r.value.trim().length > 0 &&
        r.value.length <= 500,
    )
    .slice(0, MAX_DROP_RULES)
    .map((r) => ({
      kind: r.kind as RuleKind,
      field: String(r.field),
      op: r.op as RuleOp,
      value: String(r.value).trim(),
    }))
  if (drop.length) rules.drop = drop
  return rules
}

/** True when a rule matches a value; case is ignored. */
export function ruleMatches(rule: Pick<DropRule, 'op' | 'value'>, actual: string): boolean {
  const a = actual.toLowerCase()
  const v = rule.value.toLowerCase()
  if (rule.op === 'equals') return a === v
  if (rule.op === 'starts_with') return a.startsWith(v)
  return a.includes(v)
}
