import { decryptSecret, encryptSecret, uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'
import type { ActionMethod, ActionRunVia } from './schema'

/**
 * Safe actions: requests the owner set up per product and a person runs on an
 * emergency ("Restart the API"). Octadash never runs one by itself. The
 * secret header is encrypted and never comes back to a screen.
 */

export interface ActionInput {
  name: string
  note: string
  method: ActionMethod
  url: string
  /** Header that carries a secret ("Authorization"); null for none. */
  headerName: string | null
  /** Its value: undefined keeps the saved one, null removes it. */
  headerValue?: string | null
  body: string | null
}

/** The actions of a product, without the secret: `hasSecret` says whether one is saved. */
export async function listActions(db: Db, orgId: string, projectIds: string[]) {
  if (projectIds.length === 0) return []
  const rows = await db
    .selectFrom('emergency_action')
    .select([
      'id',
      'project_id',
      'name',
      'note',
      'method',
      'url',
      'header_name',
      'body',
      'created_at',
      'updated_at',
    ])
    .select((eb) => eb('header_value', 'is not', null).as('has_secret'))
    .where('org_id', '=', orgId)
    .where('project_id', 'in', projectIds)
    .orderBy('name')
    .execute()
  return rows.map((row) => ({ ...row, has_secret: Boolean(row.has_secret) }))
}

export type EmergencyAction = Awaited<ReturnType<typeof listActions>>[number]

export async function saveAction(
  db: Db,
  orgId: string,
  projectId: string,
  input: ActionInput & { id?: string },
  options: { secret: string; userId: string | null },
): Promise<string | null> {
  const headerName = input.headerName?.trim() || null
  const value =
    input.headerValue === undefined
      ? undefined
      : input.headerValue
        ? encryptSecret(input.headerValue, options.secret)
        : null
  const fields = {
    name: input.name.trim(),
    note: input.note.trim(),
    method: input.method,
    url: input.url.trim(),
    header_name: headerName,
    body: input.method === 'GET' ? null : input.body?.trim() || null,
  }
  if (input.id) {
    const row = await db
      .updateTable('emergency_action')
      .set({
        ...fields,
        // No header name: no secret either.
        ...(headerName
          ? value === undefined
            ? {}
            : { header_value: value }
          : { header_value: null }),
        updated_at: new Date(),
      })
      .where('org_id', '=', orgId)
      .where('project_id', '=', projectId)
      .where('id', '=', input.id)
      .returning('id')
      .executeTakeFirst()
    return row?.id ?? null
  }
  const project = await db
    .selectFrom('project')
    .select('id')
    .where('org_id', '=', orgId)
    .where('id', '=', projectId)
    .executeTakeFirst()
  if (!project) return null
  const id = uuidv7()
  await db
    .insertInto('emergency_action')
    .values({
      id,
      org_id: orgId,
      project_id: projectId,
      ...fields,
      header_value: headerName ? (value ?? null) : null,
      created_by: options.userId,
    })
    .execute()
  return id
}

export async function deleteAction(db: Db, orgId: string, actionId: string) {
  const row = await db
    .deleteFrom('emergency_action')
    .where('org_id', '=', orgId)
    .where('id', '=', actionId)
    .returning(['id', 'name', 'project_id'])
    .executeTakeFirst()
  return row ?? null
}

/** One action with its secret decrypted, only to run it. */
export async function actionToRun(db: Db, orgId: string, actionId: string, secret: string) {
  const row = await db
    .selectFrom('emergency_action')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', actionId)
    .executeTakeFirst()
  if (!row) return null
  let headerValue: string | null = null
  if (row.header_name && row.header_value) {
    try {
      headerValue = decryptSecret(row.header_value, secret)
    } catch {
      headerValue = null
    }
  }
  return { ...row, header_value: headerValue }
}

/** A run of the same action on the same emergency less than this long ago is refused. */
export const ACTION_COOLDOWN_MS = 60_000

/**
 * Starts a run, unless the same action ran on this emergency within the
 * cooldown (two people clicking at once run it once). Returns the run id, or
 * null when refused.
 */
export async function startActionRun(
  db: Db,
  input: {
    orgId: string
    actionId: string
    actionName: string
    incidentId: string
    userId: string | null
    via: ActionRunVia
    at?: Date
  },
): Promise<string | null> {
  const at = input.at ?? new Date()
  return db.transaction().execute(async (trx) => {
    // One at a time per action and emergency, across every web process.
    await sql`select pg_advisory_xact_lock(hashtext(${`action:${input.actionId}:${input.incidentId}`}))`.execute(
      trx,
    )
    const recent = await trx
      .selectFrom('action_run')
      .select('id')
      .where('action_id', '=', input.actionId)
      .where('incident_id', '=', input.incidentId)
      .where('started_at', '>', new Date(at.getTime() - ACTION_COOLDOWN_MS))
      .executeTakeFirst()
    if (recent) return null
    const id = uuidv7(at.getTime())
    await trx
      .insertInto('action_run')
      .values({
        id,
        org_id: input.orgId,
        action_id: input.actionId,
        action_name: input.actionName,
        incident_id: input.incidentId,
        user_id: input.userId,
        via: input.via,
        started_at: at,
      })
      .execute()
    return id
  })
}

/** Records what the address answered, and the run in the emergency's timeline. */
export async function finishActionRun(
  db: Db,
  runId: string,
  result: { ok: boolean; status: number | null; detail: string },
  at: Date = new Date(),
) {
  const run = await db
    .updateTable('action_run')
    .set({
      ok: result.ok,
      status: result.status,
      detail: result.detail.slice(0, 500),
      finished_at: at,
    })
    .where('id', '=', runId)
    .returning(['org_id', 'incident_id', 'user_id', 'action_name'])
    .executeTakeFirst()
  if (!run) return
  await db
    .insertInto('incident_event')
    .values({
      id: uuidv7(at.getTime()),
      org_id: run.org_id,
      incident_id: run.incident_id,
      user_id: run.user_id,
      kind: 'action',
      body: JSON.stringify({
        name: run.action_name,
        ok: result.ok,
        status: result.status,
      }),
    })
    .execute()
}

/** The runs on an emergency, newest first. */
export function listActionRuns(db: Db, orgId: string, incidentId: string) {
  return db
    .selectFrom('action_run')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('incident_id', '=', incidentId)
    .orderBy('started_at', 'desc')
    .limit(50)
    .execute()
}
