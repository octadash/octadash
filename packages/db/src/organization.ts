import { sql } from 'kysely'
import { AREAS } from './areas'
import type { Db } from './client'
import { scimConnectionId } from './scim-tokens'

export interface OrganizationSettings {
  /** ISO 4217: "BRL". */
  currency: string
  /** IANA: "America/Sao_Paulo". */
  timeZone: string
}

/** What an organization uses until someone chooses. */
export const DEFAULT_SETTINGS: OrganizationSettings = { currency: 'USD', timeZone: 'UTC' }

/** True for a zone the runtime knows ("America/Sao_Paulo", "UTC"). */
export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return value.length > 0
  } catch {
    return false
  }
}

/** True for a currency code the runtime can format ("BRL", "USD"). */
export function isCurrency(value: string): boolean {
  if (!/^[A-Z]{3}$/.test(value)) return false
  try {
    new Intl.NumberFormat('en', { style: 'currency', currency: value })
    return true
  } catch {
    return false
  }
}

export async function getOrganizationSettings(
  db: Db,
  orgId: string,
): Promise<OrganizationSettings> {
  const row = await db
    .selectFrom('organization_settings')
    .select(['currency', 'time_zone'])
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  return row ? { currency: row.currency, timeZone: row.time_zone } : DEFAULT_SETTINGS
}

/** Saves the currency and time zone. Throws on a code or zone the runtime does not know. */
export async function saveOrganizationSettings(
  db: Db,
  orgId: string,
  settings: OrganizationSettings,
) {
  if (!isCurrency(settings.currency)) throw new Error(`Unknown currency: ${settings.currency}`)
  if (!isTimeZone(settings.timeZone)) throw new Error(`Unknown time zone: ${settings.timeZone}`)
  await db
    .insertInto('organization_settings')
    .values({ org_id: orgId, currency: settings.currency, time_zone: settings.timeZone })
    .onConflict((oc) =>
      oc.column('org_id').doUpdateSet({
        currency: settings.currency,
        time_zone: settings.timeZone,
        updated_at: new Date(),
      }),
    )
    .execute()
}

export interface SummarySettings {
  enabled: boolean
  /** Local hour, 0 to 23, in the organization's time zone. */
  hour: number
  /** Null: every enabled channel. */
  channelIds: string[] | null
}

/** What the daily summary uses until someone changes it: on, at 08:00, to every channel. */
export const DEFAULT_SUMMARY: SummarySettings = { enabled: true, hour: 8, channelIds: null }

export async function getSummarySettings(db: Db, orgId: string): Promise<SummarySettings> {
  const row = await db
    .selectFrom('organization_settings')
    .select(['summary_enabled', 'summary_hour', 'summary_channel_ids'])
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  return row
    ? {
        enabled: row.summary_enabled,
        hour: row.summary_hour,
        channelIds: row.summary_channel_ids,
      }
    : DEFAULT_SUMMARY
}

export async function saveSummarySettings(db: Db, orgId: string, summary: SummarySettings) {
  if (!Number.isInteger(summary.hour) || summary.hour < 0 || summary.hour > 23)
    throw new Error(`Hour out of range: ${summary.hour}`)
  const values = {
    summary_enabled: summary.enabled,
    summary_hour: summary.hour,
    summary_channel_ids:
      summary.channelIds && summary.channelIds.length > 0 ? summary.channelIds : null,
  }
  await db
    .insertInto('organization_settings')
    .values({ org_id: orgId, ...values })
    .onConflict((oc) => oc.column('org_id').doUpdateSet({ ...values, updated_at: new Date() }))
    .execute()
}

/**
 * The organizations whose summary is on, with their time zone and hour.
 * Organizations without a settings row use the defaults, so they come too:
 * every organization that has a product. One whose team summary is off still
 * comes when someone chose to get it themselves (`enabled` false: only them).
 */
export async function listSummaryOrganizations(db: Db) {
  const personal = new Set(
    (
      await db
        .selectFrom('person_notification')
        .select('org_id')
        .where(sql<boolean>`jsonb_array_length(coalesce(routes -> 'summary', '[]'::jsonb)) > 0`)
        .execute()
    ).map((row) => row.org_id),
  )
  const rows = await db
    .selectFrom('project')
    .leftJoin('organization_settings', 'organization_settings.org_id', 'project.org_id')
    .select([
      'project.org_id',
      'organization_settings.time_zone',
      'organization_settings.summary_enabled',
      'organization_settings.summary_hour',
      'organization_settings.summary_channel_ids',
    ])
    .distinctOn('project.org_id')
    .orderBy('project.org_id')
    .execute()
  return rows
    .map((row) => ({
      orgId: row.org_id,
      timeZone: row.time_zone ?? DEFAULT_SETTINGS.timeZone,
      enabled: row.summary_enabled ?? DEFAULT_SUMMARY.enabled,
      hour: row.summary_hour ?? DEFAULT_SUMMARY.hour,
      channelIds: row.summary_channel_ids ?? null,
    }))
    .filter((row) => row.enabled || personal.has(row.orgId))
}

/**
 * Takes the day for the organization's summary. False when it was already
 * taken: by an earlier run, or by another worker at the same time.
 */
export async function claimSummaryDay(db: Db, orgId: string, day: string) {
  const row = await db
    .insertInto('daily_summary')
    .values({ org_id: orgId, day })
    .onConflict((oc) => oc.columns(['org_id', 'day']).doNothing())
    .returning('org_id')
    .executeTakeFirst()
  return Boolean(row)
}

/** True once someone hid the "Get started" list of this organization. */
export async function isGetStartedHidden(db: Db, orgId: string): Promise<boolean> {
  const row = await db
    .selectFrom('organization_settings')
    .select('get_started_hidden_at')
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  return Boolean(row?.get_started_hidden_at)
}

/** Hides the "Get started" list for everyone in the organization. */
export async function hideGetStarted(db: Db, orgId: string, at = new Date()) {
  await db
    .insertInto('organization_settings')
    .values({ org_id: orgId, get_started_hidden_at: at })
    .onConflict((oc) => oc.column('org_id').doUpdateSet({ get_started_hidden_at: at }))
    .execute()
}

/** The steps of "Get started", in the order the list shows them. */
export const GET_STARTED_STEPS = ['product', 'area', 'alerts', 'watcher', 'invite'] as const
export type GetStartedStep = (typeof GET_STARTED_STEPS)[number]

/**
 * Which "Get started" steps the organization has done: a product, one area
 * set up (a monitor, a data source or an area marked set up), a channel that
 * can receive alerts, the install's outside watcher, and someone invited.
 */
export async function getStartedProgress(
  db: Db,
  orgId: string,
): Promise<Record<GetStartedStep, boolean>> {
  const row = await db
    .selectNoFrom((eb) => [
      eb.exists(eb.selectFrom('project').select('id').where('org_id', '=', orgId)).as('product'),
      eb
        .or([
          eb.exists(eb.selectFrom('monitor').select('id').where('org_id', '=', orgId)),
          eb.exists(eb.selectFrom('source').select('id').where('org_id', '=', orgId)),
          eb.exists(
            eb
              .selectFrom('project_area')
              .select('project_id')
              .where('org_id', '=', orgId)
              .where('area', 'in', AREAS)
              .where('state', '=', 'set_up'),
          ),
        ])
        .as('area'),
      eb
        .exists(
          eb
            .selectFrom('channel')
            .select('id')
            .where('org_id', '=', orgId)
            .where('enabled', '=', true)
            .where('user_id', 'is', null),
        )
        .as('alerts'),
      eb
        .exists(
          eb.selectFrom('octadash_instance').select('id').where('watcher_url', 'is not', null),
        )
        .as('watcher'),
      eb
        .or([
          eb.exists(
            eb.selectFrom('auth_invitation').select('id').where('organizationId', '=', orgId),
          ),
          // Someone besides the first member.
          eb.exists(
            eb.selectFrom('auth_member').select('id').where('organizationId', '=', orgId).offset(1),
          ),
        ])
        .as('invite'),
    ])
    .executeTakeFirstOrThrow()
  return {
    product: Boolean(row.product),
    area: Boolean(row.area),
    alerts: Boolean(row.alerts),
    watcher: Boolean(row.watcher),
    invite: Boolean(row.invite),
  }
}

/**
 * Deletes everything the organization has in Postgres: products (with their
 * sources, keys, monitors, areas and rules), channels, incidents and their
 * notifications, on-call schedules and escalation policies, groups and settings. Members and invitations go with the
 * organization itself, in auth. Events in ClickHouse stay until their TTL;
 * without keys or products nothing reaches them.
 */
export async function deleteOrganizationData(db: Db, orgId: string) {
  await db.transaction().execute(async (tx) => {
    for (const table of [
      'issue_comment',
      'notification',
      'incident',
      'escalation_policy',
      'oncall_schedule',
      'calendar_feed',
      'alert_rule',
      'channel',
      'product_group',
      'project',
      'organization_settings',
      'daily_summary',
      'member_seen',
      'invitation_email',
      'audit_event',
      'person_notification',
      'export_destination',
      'member_access',
      'invitation_access',
      'scim_token',
    ] as const) {
      await tx.deleteFrom(table).where('org_id', '=', orgId).execute()
    }
    // What the company directory sent by SCIM (Better Auth's tables, when present).
    for (const table of [
      'auth_scim_projection_grant',
      'auth_scim_group_member',
      'auth_scim_group',
      'auth_scim_user',
      'auth_scim_identity_tombstone',
      'auth_scim_connection_binding',
    ]) {
      const found = await sql<{
        name: string | null
      }>`select to_regclass(${table})::text as name`.execute(tx)
      if (!found.rows[0]?.name) continue
      await sql`delete from ${sql.table(table)} where "connectionId" = ${scimConnectionId(orgId)}`.execute(
        tx,
      )
    }
  })
}

/** Items a month the ingest takes for the organization; null when there is no quota. */
export async function getItemQuota(db: Db, orgId: string): Promise<number | null> {
  const row = await db
    .selectFrom('organization_settings')
    .select('monthly_item_quota')
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  return row?.monthly_item_quota ? Number(row.monthly_item_quota) : null
}

/** Sets the monthly item quota; null removes it. */
export async function setItemQuota(db: Db, orgId: string, quota: number | null) {
  if (quota !== null && (!Number.isSafeInteger(quota) || quota <= 0)) {
    throw new Error('The quota is a whole number of items above zero, or none.')
  }
  await db
    .insertInto('organization_settings')
    .values({ org_id: orgId, monthly_item_quota: quota })
    .onConflict((oc) =>
      oc.column('org_id').doUpdateSet({ monthly_item_quota: quota, updated_at: new Date() }),
    )
    .execute()
}

/** Whether an owner asked everyone in the organization to sign in with two steps. */
export async function getRequireTwoFactor(db: Db, orgId: string): Promise<boolean> {
  const row = await db
    .selectFrom('organization_settings')
    .select('require_two_factor')
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  return row?.require_two_factor === true
}

export async function setRequireTwoFactor(db: Db, orgId: string, required: boolean) {
  await db
    .insertInto('organization_settings')
    .values({ org_id: orgId, require_two_factor: required })
    .onConflict((oc) =>
      oc.column('org_id').doUpdateSet({ require_two_factor: required, updated_at: new Date() }),
    )
    .execute()
}
