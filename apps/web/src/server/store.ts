import {
  type EcommerceBreakdownRow,
  type EcommerceCouponRow,
  type EcommerceFunnel,
  type EcommerceProductRow,
  type EcommerceSummary,
  ecommerceBreakdown,
  ecommerceCoupons,
  ecommerceFunnel,
  ecommerceProducts,
  ecommerceSummary,
  getOrganizationSettings,
} from '@octadash/db'
import { services } from './context'

const DAY = 86_400_000

/** Store sales of some products over the last days, as the page and the MCP tool show them. */
export interface StoreData {
  days: number
  summary: EcommerceSummary
  funnel: EcommerceFunnel
  channels: EcommerceBreakdownRow[]
  devices: EcommerceBreakdownRow[]
  products: EcommerceProductRow[]
  coupons: EcommerceCouponRow[]
}

export async function loadStore(
  orgId: string,
  projectIds: string[] | null,
  days = 30,
  now = new Date(),
): Promise<StoreData> {
  const { db, clickhouse } = services()
  const settings = await getOrganizationSettings(db, orgId)
  const scope = {
    orgId,
    projectIds,
    from: new Date(now.getTime() - days * DAY),
    to: now,
    timeZone: settings.timeZone,
  }
  const [summary, funnel, channels, devices, products, coupons] = await Promise.all([
    ecommerceSummary(clickhouse, scope),
    ecommerceFunnel(clickhouse, scope),
    ecommerceBreakdown(clickhouse, scope, 'channel'),
    ecommerceBreakdown(clickhouse, scope, 'device'),
    ecommerceProducts(clickhouse, scope),
    ecommerceCoupons(clickhouse, scope),
  ])
  return { days, summary, funnel, channels, devices, products, coupons }
}
