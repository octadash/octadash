/**
 * The account an event belongs to. Octadash's own property is `$customer`;
 * PostHog's group analytics sends `$groups` ({ company: "acme" }) instead, so
 * an app moving from PostHog keeps its accounts without changing a line.
 */

/** Group types that name the paying account, in the order they win. */
export const ACCOUNT_GROUP_TYPES = [
  'customer',
  'account',
  'company',
  'organization',
  'organisation',
  'workspace',
  'team',
  'tenant',
]

const MAX_ACCOUNT = 200

const idOf = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return undefined
  const id = value.trim().slice(0, MAX_ACCOUNT)
  return id || undefined
}

/**
 * The account `$groups` names: the first known group type it has, else its
 * only group. Several unknown types name no account, since none of them says
 * which one pays.
 */
export function accountFromGroups(groups: unknown): string | undefined {
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return undefined
  const entries = Object.entries(groups as Record<string, unknown>)
  for (const type of ACCOUNT_GROUP_TYPES) {
    const match = entries.find(([key]) => key.toLowerCase() === type)
    const id = match && idOf(match[1])
    if (id) return id
  }
  if (entries.length === 1) return idOf(entries[0]?.[1])
  return undefined
}

/** The account the properties name: `$customer`, else the one `$groups` names. */
export function accountOf(properties: Record<string, unknown>): string | undefined {
  return idOf(properties.$customer) ?? accountFromGroups(properties.$groups)
}

/**
 * The properties with `$customer` filled in from `$groups` when the app sent
 * only groups; a `$customer` the app sent wins and is left as it is.
 */
export function withAccount(properties: Record<string, unknown>): Record<string, unknown> {
  if (idOf(properties.$customer)) return properties
  const account = accountFromGroups(properties.$groups)
  return account ? { ...properties, $customer: account } : properties
}
