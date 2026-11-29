/**
 * How a shared cost is divided between products, the same for every
 * provider and for fixed bills:
 *
 * - A product can claim the provider's own splits (`tags`: OpenAI projects
 *   or keys, Anthropic workspaces). A tagged cost goes whole to the product
 *   that claims its tag. Tags nest as "parent/child" (an OpenAI key in its
 *   project): claiming the parent takes its children too, and a child
 *   claimed by another product goes to that one, the closer claim.
 * - Everything else (untagged, or a tag nobody claims) is the rest. It goes
 *   to the products marked `rest`, divided equally, by each product's traffic
 *   that day, or by fixed percents (scaled to add up to 100). A product
 *   without a percent takes an equal part of what the typed percents leave,
 *   so switching to percents for one product does not give it everything.
 * - With no product taking the rest, it is left unassigned: still counted in
 *   the provider's total, in no product's.
 */
export interface CostShare {
  projectId: string
  tags: string[]
  rest: boolean
  /** For the fixed-percent split. */
  percent: number | null
}

export type SplitMode = 'equal' | 'traffic' | 'percent'

export const SPLIT_MODES: SplitMode[] = ['equal', 'traffic', 'percent']

/** Whether a claimed tag covers a cost's tag: the same, or a parent of it. */
export function tagCovers(claim: string, tag: string): boolean {
  return claim !== '' && (tag === claim || tag.startsWith(`${claim}/`))
}

/** The share whose claim covers the tag most closely: a key before its project. */
export function tagOwner<S extends Pick<CostShare, 'tags'>>(
  tag: string,
  shares: S[],
): S | undefined {
  let best: S | undefined
  let length = -1
  for (const s of shares)
    for (const claim of s.tags)
      if (tagCovers(claim, tag) && claim.length > length) {
        best = s
        length = claim.length
      }
  return best
}

export function splitCost(
  item: { tag: string; amount: number },
  shares: CostShare[],
  mode: SplitMode,
  /** Visitors per product on the item's day, for the traffic split. */
  traffic?: ReadonlyMap<string, number>,
): Map<string, number> {
  const out = new Map<string, number>()
  if (item.tag) {
    const owner = tagOwner(item.tag, shares)
    if (owner) {
      out.set(owner.projectId, item.amount)
      return out
    }
  }
  const rest = shares.filter((s) => s.rest)
  if (rest.length === 0) return out
  const typed = rest.reduce((n, s) => n + (s.percent === null ? 0 : Math.max(0, s.percent)), 0)
  const untyped = rest.filter((s) => s.percent === null).length
  const leftover = untyped > 0 ? Math.max(0, 100 - typed) / untyped : 0
  let weights = rest.map((s) =>
    mode === 'percent'
      ? s.percent === null
        ? leftover
        : Math.max(0, s.percent)
      : mode === 'traffic'
        ? Math.max(0, traffic?.get(s.projectId) ?? 0)
        : 1,
  )
  // No traffic that day, or no percents typed: equal parts rather than nothing.
  if (weights.every((w) => w === 0)) weights = rest.map(() => 1)
  const total = weights.reduce((a, b) => a + b, 0)
  rest.forEach((s, i) => {
    const part = (item.amount * (weights[i] ?? 0)) / total
    if (part) out.set(s.projectId, (out.get(s.projectId) ?? 0) + part)
  })
  return out
}
