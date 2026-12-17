import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * On-call layers: the schedule's own rotation may cover only some hours
 * (`hours`), and more rotations can sit over it (`layers`), each with its own
 * people, turns, time zone and hours. Business hours over nights, or one team
 * per region to follow the sun. Existing schedules keep covering every hour.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table oncall_schedule
    add column hours jsonb,
    add column layers jsonb not null default '[]'::jsonb`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table oncall_schedule drop column hours, drop column layers`.execute(db)
}
