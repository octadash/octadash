import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Explaining an emergency with AI.
 *
 * - `ai_setting`: the organization's own AI provider (OpenAI, Anthropic or
 *   OpenRouter), the model and the key, encrypted with OCTADASH_SECRET.
 *   Octadash has no AI account of its own. Off until someone turns it on.
 * - `incident_explanation`: each time someone asked for one on an emergency:
 *   the hypotheses the model wrote, each with its evidence, the tokens and
 *   what it cost. It never acts; it only answers.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table ai_setting (
      org_id uuid primary key,
      provider text not null check (provider in ('openai', 'anthropic', 'openrouter')),
      model text not null check (length(model) between 1 and 120),
      api_key text not null,
      enabled boolean not null default false,
      updated_by text,
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`
    create table incident_explanation (
      id uuid primary key,
      org_id uuid not null,
      incident_id uuid not null,
      status text not null default 'running' check (status in ('running', 'done', 'failed')),
      provider text not null,
      model text not null,
      answer jsonb,
      error text,
      input_tokens int not null default 0,
      output_tokens int not null default 0,
      cost_micros bigint not null default 0,
      requested_by text,
      created_at timestamptz not null default now(),
      finished_at timestamptz
    )`.execute(db)
  await sql`create index incident_explanation_incident on incident_explanation (incident_id, created_at desc)`.execute(
    db,
  )
  await sql`create index incident_explanation_org on incident_explanation (org_id, created_at)`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table incident_explanation`.execute(db)
  await sql`drop table ai_setting`.execute(db)
}
