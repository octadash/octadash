/**
 * What a source's items lose before they are stored, set per source. Every
 * item left out is counted (a `dropped:` row with reason `sampled` or
 * `drop_rule`), never silent. Events are never sampled: visitors, sign-ups and
 * money would stop adding up; they only have drop rules. Mask rules add to the
 * masking every log line and span gets (secrets, cards, e-mails, documents):
 * attributes of this product that hold personal data, and its own key shapes.
 */

export const RULE_KINDS = ['events', 'logs', 'spans'] as const
export type RuleKind = (typeof RULE_KINDS)[number]

/** The fields a drop rule can match, per kind. */
export const RULE_FIELDS = {
  events: ['event', 'path', 'host'],
  /** `pattern`: a pattern id from Logs › Patterns (12 hex characters), matched with equals. */
  logs: ['level', 'service', 'body', 'pattern'],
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

/** What a mask rule matches: an attribute's name, or words that start with a prefix. */
export const MASK_KINDS = ['attribute', 'prefix'] as const
export type MaskKind = (typeof MASK_KINDS)[number]

/**
 * `attribute`: the value of any attribute with this name (case ignored) becomes
 * "[secret]". `prefix`: any word starting with it ("acme_live_") becomes "[key]",
 * in the message and in every attribute. Applied to log lines and spans.
 */
export interface MaskRule {
  kind: MaskKind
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
  /** More to mask than the defaults. */
  mask?: MaskRule[]
}

export const MAX_DROP_RULES = 50
export const MAX_MASK_RULES = 50

/** A mask rule's value is fit: a name or a prefix of 3 to 100 characters with no spaces. */
export function validMaskValue(kind: MaskKind, value: string): boolean {
  if (value.length < (kind === 'prefix' ? 3 : 1) || value.length > 100) return false
  return !/\s/.test(value)
}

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
  const mask = (Array.isArray(raw.mask) ? raw.mask : [])
    .map((r) => (typeof r === 'object' && r !== null ? (r as Record<string, unknown>) : {}))
    .filter(
      (r) =>
        (MASK_KINDS as readonly unknown[]).includes(r.kind) &&
        typeof r.value === 'string' &&
        validMaskValue(r.kind as MaskKind, r.value.trim()),
    )
    .map((r) => ({ kind: r.kind as MaskKind, value: String(r.value).trim() }))
    .filter((r, i, all) => all.findIndex((o) => o.kind === r.kind && o.value === r.value) === i)
    .slice(0, MAX_MASK_RULES)
  if (mask.length) rules.mask = mask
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
