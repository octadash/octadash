import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  EXPORT_KINDS,
  type ExportDestination,
  type ExportDestinationInput,
  type ExportKind,
  isExportKind,
  listProjects,
} from '@octadash/db'
import {
  EXPORT_DESTINATION_TYPES,
  EXPORT_INTERVALS,
  EXPORT_SECRET_KEYS,
  type ExportDestinationType,
  exportConfigSchema,
  exportSender,
} from '@octadash/integrations'
import { assertPublicUrl } from '@octadash/uptime/net'
import { services } from '@/server/context'

/**
 * What a person or an assistant sends to make or change a continuous export
 * destination. Shared by the panel's form and the MCP tool, so both check the
 * same things the same way.
 */
export interface DestinationDraft {
  name: string
  type: ExportDestinationType
  kinds: string[]
  /** Product slugs; empty for every product. */
  products: string[]
  format: 'ndjson' | 'csv'
  everyMinutes: number
  /** The type's fields; a blank secret keeps the one saved. */
  fields: Record<string, string | undefined>
  enabled: boolean
}

export type DraftProblem =
  | { problem: 'name' | 'kinds' | 'interval' | 'type' }
  | { problem: 'product'; value: string }
  | { problem: 'fields'; fields: string[] }

/** The config and secrets of a draft checked against its type, secrets decrypted. */
export async function readDraft(
  orgId: string,
  draft: DestinationDraft,
  current?: ExportDestination & { secrets: Record<string, string> },
): Promise<
  | { ok: true; input: ExportDestinationInput; config: Record<string, unknown> }
  | ({ ok: false } & DraftProblem)
> {
  const { db, env } = services()
  const type = current?.type ?? draft.type
  if (!EXPORT_DESTINATION_TYPES.includes(type)) return { ok: false, problem: 'type' }
  const name = draft.name.trim()
  if (!name || name.length > 80) return { ok: false, problem: 'name' }
  const kinds = [...new Set(draft.kinds)].filter(isExportKind)
  if (kinds.length === 0 || kinds.length !== new Set(draft.kinds).size) {
    return { ok: false, problem: 'kinds' }
  }
  if (!(EXPORT_INTERVALS as readonly number[]).includes(draft.everyMinutes)) {
    return { ok: false, problem: 'interval' }
  }
  const products = await listProjects(db, orgId)
  const projectIds: string[] = []
  for (const wanted of draft.products) {
    const found = products.find(
      (p) => p.slug === wanted.trim().toLowerCase() || p.id === wanted.trim(),
    )
    if (!found) return { ok: false, problem: 'product', value: wanted }
    projectIds.push(found.id)
  }

  const secretKeys = EXPORT_SECRET_KEYS[type]
  const raw: Record<string, string> = {}
  for (const [key, value] of Object.entries(draft.fields)) {
    const text = value?.trim() ?? ''
    if (text) raw[key] = text
  }
  for (const key of secretKeys) {
    const saved = current?.secrets[key]
    if (!raw[key] && saved) raw[key] = decryptSecret(saved, env.OCTADASH_SECRET)
  }
  const parsed = exportConfigSchema(type).safeParse(raw)
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? '')))]
    return { ok: false, problem: 'fields', fields }
  }
  const config = parsed.data as Record<string, unknown>
  const plain: Record<string, unknown> = {}
  const secrets: Record<string, string | null> = {}
  for (const [key, value] of Object.entries(config)) {
    if (secretKeys.includes(key)) {
      secrets[key] = encryptSecret(String(value), env.OCTADASH_SECRET)
    } else plain[key] = value
  }
  // An optional secret cleared on purpose (the webhook's signing key) is removed.
  for (const key of secretKeys) if (!(key in config)) secrets[key] = null

  return {
    ok: true,
    config,
    input: {
      name,
      type,
      kinds,
      projectIds: projectIds.length > 0 ? projectIds : null,
      format: draft.format === 'csv' ? 'csv' : 'ndjson',
      everyMinutes: draft.everyMinutes,
      config: plain,
      secrets,
      enabled: draft.enabled,
    },
  }
}

/** Delivers a test (a POST, a small file) with the config as given; the error text when it fails. */
export async function testDestination(
  type: ExportDestinationType,
  config: Record<string, unknown>,
): Promise<string | null> {
  const { env } = services()
  try {
    await exportSender(type, config, {
      fetch,
      timeoutMs: 15_000,
      guard: async (url) => {
        await assertPublicUrl(url, env.OCTADASH_UPTIME_ALLOW_PRIVATE)
      },
    }).test()
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/** The saved config with its secrets decrypted, to test a saved destination. */
export function savedConfig(destination: {
  config: Record<string, unknown>
  secrets: Record<string, string>
}) {
  const { env } = services()
  const config = { ...destination.config }
  for (const [key, value] of Object.entries(destination.secrets)) {
    config[key] = decryptSecret(value, env.OCTADASH_SECRET)
  }
  return config
}

/** Where it sends, in a few words: the webhook's host or the bucket and folder. */
export function destinationTarget(destination: Pick<ExportDestination, 'type' | 'config'>) {
  const config = destination.config
  if (destination.type === 'webhook') {
    try {
      return new URL(String(config.url)).host
    } catch {
      return String(config.url ?? '')
    }
  }
  const prefix = String(config.prefix ?? '').replace(/^\/+|\/+$/g, '')
  return `${String(config.bucket ?? '')}${prefix ? `/${prefix}` : ''}`
}

/** Paused, failing (the last run ended in an error), waiting for its first run, or sending. */
export function destinationState(destination: ExportDestination) {
  if (!destination.enabled) return 'paused' as const
  if (destination.lastError) return 'failing' as const
  if (!destination.lastRunAt) return 'waiting' as const
  return 'sending' as const
}

/**
 * The first moment a backfill sends: the start of a day (UTC) in the past,
 * given as YYYY-MM-DD. Null when it is not a day, or not before today.
 */
export function backfillStart(day: string, now = new Date()): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day.trim())) return null
  const from = new Date(`${day.trim()}T00:00:00.000Z`)
  if (Number.isNaN(from.getTime()) || from.toISOString().slice(0, 10) !== day.trim()) return null
  return from.getTime() < now.getTime() ? from : null
}

/** How a destination's backfill stands, for the list and the MCP. */
export function backfillState(destination: ExportDestination) {
  const backfill = destination.backfill
  if (!backfill) return null
  return {
    from: backfill.from.slice(0, 10),
    state: backfill.finishedAt
      ? ('done' as const)
      : backfill.error
        ? ('failing' as const)
        : ('sending' as const),
    rowsSent: backfill.rowsSent,
    error: backfill.error,
    finishedAt: backfill.finishedAt,
  }
}

export const ALL_EXPORT_KINDS = Object.keys(EXPORT_KINDS) as ExportKind[]
