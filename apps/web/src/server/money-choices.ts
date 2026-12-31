import { decryptSecret } from '@octadash/core'
import type { ConnectionRow } from '@octadash/db'
import { type GatewayBalance, type GatewayProduct, moneyGateway } from '@octadash/integrations'
import { services } from './context'

export interface MoneyChoices {
  /** The gateway's products, for "Only these products"; null when not read. */
  products: GatewayProduct[] | null
  /** The account's apps, for "By app" (RevenueCat); null when the gateway has none or did not answer. */
  apps: GatewayProduct[] | null
}

/**
 * What a product can pick from on a payment account, read with the key it
 * keeps: so a product ticks "Example (App Store)" instead of typing its id.
 * Each list is null when the gateway has none or does not answer in time;
 * then the ids are typed.
 */
export async function moneyChoices(
  row: ConnectionRow,
  want: { products?: boolean } = {},
): Promise<MoneyChoices> {
  const gateway = moneyGateway(row.integration)
  if (!gateway) return { products: null, apps: null }
  let key = ''
  try {
    const stored = JSON.parse(row.secrets) as Record<string, string>
    if (stored.key) key = decryptSecret(stored.key, services().env.OCTADASH_SECRET)
  } catch {}
  if (!key) return { products: null, apps: null }
  const ctx = { fetch, signal: AbortSignal.timeout(8_000) }
  const read = async (list: Promise<GatewayProduct[]> | null, max: number) => {
    if (!list) return null
    try {
      return (await list).slice(0, max)
    } catch {
      return null
    }
  }
  const [products, apps] = await Promise.all([
    read(want.products && gateway.hasProducts ? gateway.products({ key }, ctx) : null, 200),
    read(gateway.apps ? gateway.apps({ key }, ctx) : null, 100),
  ])
  return { products, apps }
}

/** A list to pick from that still shows the ids already chosen, even one the gateway no longer lists. */
export function withChosenApps(
  apps: GatewayProduct[] | null,
  chosen: string[],
): GatewayProduct[] | null {
  if (!apps) return null
  const known = new Set(apps.map((a) => a.id))
  return [...apps, ...chosen.filter((id) => !known.has(id)).map((id) => ({ id, name: id }))]
}

export interface AccountBalance {
  connection: { id: string; name: string; gateway: string }
  /** null when the gateway did not answer in time or the key cannot read it. */
  balance: GatewayBalance | null
}

/**
 * What each payment account holds at the gateway now, read live with its key,
 * for the gateways that can say (Stripe, Asaas, AbacatePay). An account serving several
 * products has one balance for all of them.
 */
export async function moneyBalances(rows: ConnectionRow[]): Promise<AccountBalance[]> {
  return Promise.all(
    rows
      .filter((row) => moneyGateway(row.integration)?.balance)
      .map(async (row) => {
        const gateway = moneyGateway(row.integration)
        const connection = { id: row.id, name: row.name, gateway: row.integration }
        let key = ''
        try {
          const stored = JSON.parse(row.secrets) as Record<string, string>
          if (stored.key) key = decryptSecret(stored.key, services().env.OCTADASH_SECRET)
        } catch {}
        if (!key || !gateway?.balance) return { connection, balance: null }
        try {
          const balance = await gateway.balance(
            { key },
            { fetch, signal: AbortSignal.timeout(8_000) },
          )
          return { connection, balance }
        } catch {
          return { connection, balance: null }
        }
      }),
  )
}
