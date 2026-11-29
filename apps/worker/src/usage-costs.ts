import type { EventRow, UsageCostRow } from '@octadash/db'

/**
 * `$cost` events: what an app paid a provider for one use that is not a model
 * call (a map load, a phone minute, a WhatsApp conversation, a search API
 * request). The app says who was paid and how much, in any currency:
 *
 *   $cost_provider  "Google Maps" (required)
 *   $cost_item      "Dynamic Maps", the SKU or API
 *   $cost_quantity  1 by default
 *   $cost_unit      "map load", "minute"
 *   $cost_amount    what it cost, in major units (0.007); or
 *   $cost_unit_price, multiplied by the quantity
 *   $cost_currency  "USD" by default
 *   $customer       the app's customer, for cost per customer
 *
 * The other properties are kept as tags (a mission, a feature). An event with
 * no amount is kept with `priced` 0: the unit price set in Costs for its
 * provider and item prices it (Octadash never guesses one). An event with no
 * provider is still kept in `events`, just not counted.
 */

const MAX_TAGS = 50

const number = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(n) ? n : null
}
const label = (value: unknown, max = 200) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

/** The app's customer id: a string, or a number sent as one. */
export function customerOf(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return label(value)
}

export function usageCostsFromEvents(events: EventRow[]): UsageCostRow[] {
  const rows: UsageCostRow[] = []
  for (const event of events) {
    if (event.event !== '$cost') continue
    let p: Record<string, unknown>
    try {
      p = JSON.parse(event.properties) as Record<string, unknown>
    } catch {
      continue
    }
    const provider = label(p.$cost_provider, 100)
    if (!provider) continue
    const quantity = number(p.$cost_quantity) ?? 1
    const unitPrice = number(p.$cost_unit_price)
    const amount = number(p.$cost_amount) ?? (unitPrice === null ? null : unitPrice * quantity)
    const currency = label(p.$cost_currency, 3).toUpperCase()
    const tags: Record<string, string> = {}
    for (const [name, value] of Object.entries(p)) {
      if (name.startsWith('$') || Object.keys(tags).length >= MAX_TAGS) continue
      if (typeof value === 'string') tags[name.slice(0, 100)] = value.slice(0, 200)
      else if (typeof value === 'number' || typeof value === 'boolean')
        tags[name.slice(0, 100)] = String(value)
    }
    rows.push({
      org_id: event.org_id,
      project_id: event.project_id,
      source_id: event.source_id,
      timestamp: event.timestamp,
      provider,
      item: label(p.$cost_item),
      quantity,
      unit: label(p.$cost_unit, 50),
      amount_micros: amount === null ? 0 : Math.round(amount * 1e6),
      priced: amount === null ? 0 : 1,
      currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD',
      customer: customerOf(p.$customer),
      tags,
      event_uuid: event.uuid,
    })
  }
  return rows
}
