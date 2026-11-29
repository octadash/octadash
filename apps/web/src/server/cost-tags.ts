import { decryptSecret } from '@octadash/core'
import type { ConnectionRow } from '@octadash/db'
import { type CostTag, costProvider } from '@octadash/integrations'
import { services } from './context'

/**
 * The provider's own projects, workspaces or keys of a cost connection, by
 * name, read with the key it keeps: so a product picks "Site key 2" from
 * a list instead of typing its id. OpenAI lists each project's keys under it. Null when the provider has none to offer
 * or does not answer in time; then the ids are typed.
 */
export async function connectionTags(row: ConnectionRow): Promise<CostTag[] | null> {
  const provider = costProvider(row.integration)
  if (!provider) return null
  try {
    const stored = JSON.parse(row.secrets) as Record<string, string>
    if (!stored.key) return null
    const key = decryptSecret(stored.key, services().env.OCTADASH_SECRET)
    const tags = await provider.tags({ key }, { fetch, signal: AbortSignal.timeout(8_000) })
    return tags.slice(0, 500)
  } catch {
    return null
  }
}

/** The tags of every connection given, by connection id, read side by side. */
export async function tagsByConnection(
  rows: ConnectionRow[],
): Promise<Map<string, CostTag[] | null>> {
  const read = await Promise.all(rows.map(async (r) => [r.id, await connectionTags(r)] as const))
  return new Map(read)
}

/** A list to pick from that still shows the tags already chosen, even one the provider no longer lists. */
export function withChosen(tags: CostTag[] | null, chosen: string[]): CostTag[] | null {
  if (!tags) return null
  const known = new Set(tags.map((t) => t.id))
  return [...tags, ...chosen.filter((id) => !known.has(id)).map((id) => ({ id, name: id }))]
}
