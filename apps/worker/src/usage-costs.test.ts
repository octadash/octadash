import type { EventRow } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { usageCostsFromEvents } from './usage-costs'

const event = (properties: Record<string, unknown>, name = '$cost'): EventRow => ({
  org_id: '00000000-0000-4000-8000-000000000001',
  project_id: '00000000-0000-4000-8000-000000000002',
  source_id: '00000000-0000-4000-8000-000000000003',
  uuid: '00000000-0000-4000-8000-000000000004',
  timestamp: '2026-11-28 12:00:00.000',
  received_at: '2026-11-28 12:00:00.100',
  event: name,
  distinct_id: '',
  session_id: '',
  properties: JSON.stringify(properties),
})

describe('usageCostsFromEvents', () => {
  it('reads a $cost event exactly, to the millionth', () => {
    const [row] = usageCostsFromEvents([
      event({
        $cost_provider: 'Google Maps',
        $cost_item: 'Dynamic Maps',
        $cost_quantity: 3,
        $cost_unit: 'map load',
        $cost_amount: 0.021,
        $cost_currency: 'usd',
        $customer: 'cus_123',
        mission: 'm-9',
        retried: true,
      }),
    ])
    expect(row).toMatchObject({
      provider: 'Google Maps',
      item: 'Dynamic Maps',
      quantity: 3,
      unit: 'map load',
      amount_micros: 21_000,
      priced: 1,
      currency: 'USD',
      customer: 'cus_123',
      tags: { mission: 'm-9', retried: 'true' },
      event_uuid: '00000000-0000-4000-8000-000000000004',
    })
  })

  it('multiplies a unit price by the quantity', () => {
    const [row] = usageCostsFromEvents([
      event({ $cost_provider: 'Vono', $cost_quantity: 2.5, $cost_unit_price: '0.000123' }),
    ])
    expect(row?.amount_micros).toBe(308)
    expect(row?.currency).toBe('USD')
  })

  it('takes a numeric customer and a BRL amount', () => {
    const [row] = usageCostsFromEvents([
      event({ $cost_provider: 'Resend', $cost_amount: 7.9, $cost_currency: 'BRL', $customer: 42 }),
    ])
    expect(row).toMatchObject({ amount_micros: 7_900_000, currency: 'BRL', customer: '42' })
  })

  it('keeps a use sent without an amount for the price set in Costs', () => {
    const [row] = usageCostsFromEvents([
      event({ $cost_provider: 'Google Maps', $cost_item: 'Dynamic Maps', $cost_quantity: 4 }),
    ])
    expect(row).toMatchObject({ quantity: 4, amount_micros: 0, priced: 0 })
  })

  it('counts nothing without a provider, and ignores other events', () => {
    expect(
      usageCostsFromEvents([
        event({ $cost_amount: 1 }),
        event({ $cost_provider: 'Twilio', $cost_amount: 1 }, 'signed_up'),
      ]),
    ).toEqual([])
  })
})
