/**
 * The number cards at the top of the Overview, a group and a product page, in
 * their default order. Each person picks which ones show and in what order
 * (Customize); without a choice, every card shows in this order. A card whose
 * area no product in view uses stays hidden whatever the choice.
 */
export const OVERVIEW_CARDS = [
  'uptime',
  'emergencies',
  'response',
  'security',
  'visitors',
  'pageviews',
  'signups',
  'active',
  'errors',
  'logErrors',
  'revenue',
  'mrr',
  'churn',
  'costs',
  'ai',
  'result',
] as const
export type OverviewCard = (typeof OVERVIEW_CARDS)[number]

export function isOverviewCard(value: unknown): value is OverviewCard {
  return typeof value === 'string' && (OVERVIEW_CARDS as readonly string[]).includes(value)
}

/** Known cards only, each once, in the order given; null when none is left. */
export function cleanCards(raw: unknown): OverviewCard[] | null {
  if (!Array.isArray(raw)) return null
  const cards = [...new Set(raw.filter(isOverviewCard))]
  return cards.length > 0 ? cards : null
}

/** What shows: the person's choice, or every card in the default order. */
export function shownCards(choice: OverviewCard[] | null): OverviewCard[] {
  return choice ?? [...OVERVIEW_CARDS]
}
