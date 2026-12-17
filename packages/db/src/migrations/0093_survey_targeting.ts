import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Surveys, step 2: a multiple-choice kind (`choice`, with its options), a
 * page the survey shows on (`page`, `*` for any part, like goals) and a
 * segment of people it is for (`segment_id`). Deleting the segment turns the
 * survey off in code before the row goes, so a survey meant for a few never
 * reaches everyone; the foreign key only clears the id.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table survey drop constraint if exists survey_kind_check`.execute(db)
  await sql`alter table survey add constraint survey_kind_check
    check (kind in ('nps', 'csat', 'feedback', 'choice'))`.execute(db)
  await sql`alter table survey
    add column options text[] not null default '{}',
    add column page text,
    add column segment_id uuid references segment (id) on delete set null`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table survey drop column options, drop column page, drop column segment_id`.execute(
    db,
  )
  await sql`delete from survey where kind = 'choice'`.execute(db)
  await sql`alter table survey drop constraint survey_kind_check`.execute(db)
  await sql`alter table survey add constraint survey_kind_check
    check (kind in ('nps', 'csat', 'feedback'))`.execute(db)
}
