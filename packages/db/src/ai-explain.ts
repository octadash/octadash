import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'

export type AiProviderName = 'openai' | 'anthropic' | 'openrouter'

export interface AiSetting {
  provider: AiProviderName
  model: string
  /** Encrypted; only the server that runs the call opens it. */
  apiKey: string
  enabled: boolean
  updatedBy: string | null
  updatedAt: Date
}

/** An "Explain" that has run this long without an answer is taken as lost (the server restarted). */
export const EXPLAIN_STALE_MS = 5 * 60_000
/** Explanations kept per emergency in the list; older ones stay in the table. */
export const EXPLANATIONS_SHOWN = 5

export async function getAiSetting(db: Db, orgId: string): Promise<AiSetting | null> {
  const row = await db
    .selectFrom('ai_setting')
    .selectAll()
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  if (!row) return null
  return {
    provider: row.provider,
    model: row.model,
    apiKey: row.api_key,
    enabled: row.enabled,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  }
}

/** Saves the provider and model; the key only when one is given (blank keeps the old one). */
export async function saveAiSetting(
  db: Db,
  orgId: string,
  input: { provider: AiProviderName; model: string; apiKey: string | null; enabled: boolean },
  by: string,
): Promise<boolean> {
  const existing = await getAiSetting(db, orgId)
  const apiKey = input.apiKey ?? existing?.apiKey
  if (!apiKey) return false
  const values = {
    provider: input.provider,
    model: input.model,
    api_key: apiKey,
    enabled: input.enabled,
    updated_by: by,
    updated_at: new Date(),
  }
  await db
    .insertInto('ai_setting')
    .values({ org_id: orgId, ...values })
    .onConflict((oc) => oc.column('org_id').doUpdateSet(values))
    .execute()
  return true
}

export async function deleteAiSetting(db: Db, orgId: string): Promise<void> {
  await db.deleteFrom('ai_setting').where('org_id', '=', orgId).execute()
}

/** What an AI call on an incident was for. */
export type AiPurpose = 'explain' | 'postmortem'

export interface ExplanationRow {
  id: string
  incidentId: string
  status: 'running' | 'done' | 'failed'
  provider: string
  model: string
  answer: unknown
  error: string | null
  inputTokens: number
  outputTokens: number
  costMicros: number
  requestedBy: string | null
  createdAt: Date
  finishedAt: Date | null
}

type Row = {
  id: string
  incident_id: string
  status: 'running' | 'done' | 'failed'
  provider: string
  model: string
  answer: unknown
  error: string | null
  input_tokens: number
  output_tokens: number
  cost_micros: string
  requested_by: string | null
  created_at: Date
  finished_at: Date | null
}

const toRow = (r: Row, now: Date): ExplanationRow => {
  const stale = r.status === 'running' && now.getTime() - r.created_at.getTime() > EXPLAIN_STALE_MS
  return {
    id: r.id,
    incidentId: r.incident_id,
    status: stale ? 'failed' : r.status,
    provider: r.provider,
    model: r.model,
    answer: r.answer,
    error: stale ? 'lost' : r.error,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    costMicros: Number(r.cost_micros),
    requestedBy: r.requested_by,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
  }
}

/**
 * The latest explanations of one emergency (or the post-mortem drafts the AI
 * wrote for it), newest first. One still running for too long reads as failed.
 */
export async function listExplanations(
  db: Db,
  orgId: string,
  incidentId: string,
  now = new Date(),
  limit = EXPLANATIONS_SHOWN,
  purpose: AiPurpose = 'explain',
): Promise<ExplanationRow[]> {
  const rows = await db
    .selectFrom('incident_explanation')
    .select([
      'id',
      'incident_id',
      'status',
      'provider',
      'model',
      'answer',
      'error',
      'input_tokens',
      'output_tokens',
      'cost_micros',
      'requested_by',
      'created_at',
      'finished_at',
    ])
    .where('org_id', '=', orgId)
    .where('incident_id', '=', incidentId)
    .where('purpose', '=', purpose)
    .orderBy('created_at', 'desc')
    .limit(limit)
    .execute()
  return rows.map((r) => toRow(r as Row, now))
}

/**
 * Starts an explanation (or a post-mortem draft), unless one of the same
 * emergency and purpose is still running (then null: two clicks never pay twice).
 */
export async function startExplanation(
  db: Db,
  input: {
    orgId: string
    incidentId: string
    provider: string
    model: string
    by: string | null
    purpose?: AiPurpose
  },
  now = new Date(),
): Promise<string | null> {
  const purpose = input.purpose ?? 'explain'
  return db.transaction().execute(async (trx) => {
    // One at a time per emergency, also across two servers.
    await sql`select pg_advisory_xact_lock(hashtext(${`${purpose}:${input.incidentId}`}))`.execute(
      trx,
    )
    const running = await trx
      .selectFrom('incident_explanation')
      .select('id')
      .where('incident_id', '=', input.incidentId)
      .where('purpose', '=', purpose)
      .where('status', '=', 'running')
      .where('created_at', '>', new Date(now.getTime() - EXPLAIN_STALE_MS))
      .executeTakeFirst()
    if (running) return null
    const id = uuidv7()
    await trx
      .insertInto('incident_explanation')
      .values({
        id,
        org_id: input.orgId,
        incident_id: input.incidentId,
        provider: input.provider,
        model: input.model,
        requested_by: input.by,
        created_at: now,
        purpose,
      })
      .execute()
    return id
  })
}

export async function finishExplanation(
  db: Db,
  id: string,
  result: { answer: unknown; inputTokens: number; outputTokens: number; costMicros: number },
): Promise<void> {
  await db
    .updateTable('incident_explanation')
    .set({
      status: 'done',
      answer: JSON.stringify(result.answer),
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
      cost_micros: result.costMicros,
      finished_at: new Date(),
    })
    .where('id', '=', id)
    .execute()
}

/** A failed call still counts the tokens it spent, when the provider said. */
export async function failExplanation(
  db: Db,
  id: string,
  error: string,
  spent: { inputTokens: number; outputTokens: number; costMicros: number } = {
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
  },
): Promise<void> {
  await db
    .updateTable('incident_explanation')
    .set({
      status: 'failed',
      error: error.slice(0, 300),
      input_tokens: spent.inputTokens,
      output_tokens: spent.outputTokens,
      cost_micros: spent.costMicros,
      finished_at: new Date(),
    })
    .where('id', '=', id)
    .execute()
}

/** What explanations cost the organization since a moment: count and millionths of a dollar. */
export async function explanationSpend(
  db: Db,
  orgId: string,
  since: Date,
): Promise<{ count: number; costMicros: number }> {
  const row = await db
    .selectFrom('incident_explanation')
    .select((eb) => [
      eb.fn.countAll<string>().as('n'),
      eb.fn.coalesce(eb.fn.sum<string>('cost_micros'), sql<string>`0`).as('cost'),
    ])
    .where('org_id', '=', orgId)
    .where('created_at', '>=', since)
    .executeTakeFirst()
  return { count: Number(row?.n ?? 0), costMicros: Number(row?.cost ?? 0) }
}
