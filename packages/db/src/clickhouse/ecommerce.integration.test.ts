import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import {
  ecommerceBreakdown,
  ecommerceCoupons,
  ecommerceFunnel,
  ecommerceProducts,
  ecommerceSummary,
} from './ecommerce'
import { migrateClickHouse } from './migrate'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000e0c01'
const project = '00000000-0000-4000-8000-0000000e0c02'
const DAY = 86_400_000
const now = new Date()
const ago = (days: number, minutes = 0) => new Date(now.getTime() - days * DAY - minutes * 60_000)
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')

describe.skipIf(!chUrl)('ecommerce (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  let n = 0
  const event = (
    who: string,
    name: string,
    at: Date,
    properties: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ) => ({
    org_id: org,
    project_id: project,
    uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    timestamp: time(at),
    event: name,
    distinct_id: '',
    visitor_id: who,
    properties: JSON.stringify(properties),
    retention_days: 395,
    ...extra,
  })
  const scope = { orgId: org, projectIds: [project], from: ago(7), to: now }
  const clean = () =>
    client.command({
      query: `ALTER TABLE events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await clean()
    const shoes = { product_id: 'shoe-1', name: 'Trail shoe', price: 79.9, quantity: 2 }
    const socks = { product_id: 'sock-1', name: 'Wool socks', price: '12.50', quantity: 1 }
    await client.insert({
      table: 'events',
      format: 'JSONEachRow',
      values: [
        // Ana: Google, phone; views, adds, buys with a coupon. The server sends the same order again.
        event(
          'ana',
          '$pageview',
          ago(1, 30),
          {},
          { referrer_host: 'www.google.com', device: 'mobile' },
        ),
        event('ana', 'Product Viewed', ago(1, 29), shoes),
        event('ana', 'Product Added', ago(1, 28), shoes),
        event('ana', 'Checkout Started', ago(1, 27)),
        event('ana', 'Order Completed', ago(1, 26), {
          order_id: 'A-1',
          total: 172.3,
          currency: 'brl',
          coupon: 'WELCOME10',
          discount: 15.98,
          products: [shoes, socks],
        }),
        event('ana', 'Order Completed', ago(1, 25), {
          order_id: 'A-1',
          total: 172.3,
          currency: 'BRL',
        }),
        // Bruno: direct, desktop; GA4 names, abandons the checkout.
        event('bruno', '$pageview', ago(2), {}, { device: 'desktop' }),
        event('bruno', 'view_item', ago(2), {
          items: [{ item_id: 'shoe-1', item_name: 'Trail shoe' }],
        }),
        event('bruno', 'add_to_cart', ago(2)),
        event('bruno', 'begin_checkout', ago(2)),
        // Carla: direct, desktop; adds to the cart and leaves. Bought before the period, buys again in dollars.
        event('carla', 'purchase', ago(30), { transaction_id: 'C-0', value: 10, currency: 'USD' }),
        event('carla', '$pageview', ago(3), {}, { device: 'desktop' }),
        event('carla', 'add_to_cart', ago(3)),
        event('carla', '$pageview', ago(4), {}, { device: 'desktop' }),
        event('carla', 'purchase', ago(4), {
          transaction_id: 'C-1',
          currency: 'USD',
          items: [{ item_id: 'sock-1', item_name: 'Wool socks', price: 9.99, quantity: 3 }],
        }),
        event('carla', 'refund', ago(3), { transaction_id: 'C-1', value: 9.99, currency: 'USD' }),
      ],
    })
  })
  afterAll(clean)

  it('counts each order once, per currency, with exact amounts', async () => {
    expect(await ecommerceSummary(client, scope)).toEqual({
      orders: 2,
      buyers: 2,
      repeatBuyers: 1,
      revenue: [
        { currency: 'BRL', value: '172.3', orders: 1, average: '172.3' },
        // No total: the sum of its items, 3 × 9.99.
        { currency: 'USD', value: '29.97', orders: 1, average: '29.97' },
      ],
      refunds: { orders: 1, amounts: [{ currency: 'USD', value: '9.99' }] },
    })
  })

  it('follows each visit through the steps and says where it stopped', async () => {
    expect(await ecommerceFunnel(client, scope)).toEqual({
      visits: 4,
      viewed: 2,
      carted: 3,
      checkout: 2,
      purchased: 2,
      abandonedCarts: 1,
      abandonedCheckouts: 1,
    })
  })

  it('converts by the channel and the device of the visit', async () => {
    expect(await ecommerceBreakdown(client, scope, 'channel')).toEqual([
      { value: 'direct', visits: 3, purchased: 1, orders: 1 },
      { value: 'search', visits: 1, purchased: 1, orders: 1 },
    ])
    expect(await ecommerceBreakdown(client, scope, 'device')).toEqual([
      { value: 'desktop', visits: 3, purchased: 1, orders: 1 },
      { value: 'mobile', visits: 1, purchased: 1, orders: 1 },
    ])
  })

  it('lists what sells and what is only viewed, and the coupons', async () => {
    expect(await ecommerceProducts(client, scope)).toEqual([
      {
        id: 'sock-1',
        name: 'Wool socks',
        views: 0,
        orders: 2,
        units: 4,
        revenue: [
          { currency: 'BRL', value: '12.5' },
          { currency: 'USD', value: '29.97' },
        ],
      },
      {
        id: 'shoe-1',
        name: 'Trail shoe',
        views: 2,
        orders: 1,
        units: 2,
        revenue: [{ currency: 'BRL', value: '159.8' }],
      },
    ])
    expect(await ecommerceCoupons(client, scope)).toEqual([
      {
        coupon: 'WELCOME10',
        orders: 1,
        revenue: [{ currency: 'BRL', value: '172.3' }],
        discount: [{ currency: 'BRL', value: '15.98' }],
      },
    ])
  })
})
