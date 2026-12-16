import { type AuditAction, recordAudit } from '@octadash/db'
import { type AuditTarget, warn } from './audit'
import { services } from './context'
import { requireOrg } from './session'

/** Records a change the signed-in person just made in the panel. */
export async function audit(
  action: AuditAction,
  target: AuditTarget = {},
  detail?: Record<string, unknown>,
) {
  try {
    const { org, user } = await requireOrg()
    await recordAudit(services().db, {
      orgId: org.id,
      actorId: user.id,
      actorName: user.name?.trim() || user.email,
      via: 'panel',
      action,
      targetId: target.id ?? null,
      targetName: target.name ?? null,
      projectId: target.projectId ?? null,
      detail,
    })
  } catch (err) {
    warn(action, err)
  }
}

/**
 * One line per emergency for a change made to several at once ("I'm on these
 * too"), named by what is down or what happened.
 */
export async function auditIncidents(
  action:
    | 'take_emergencies'
    | 'add_emergency_note'
    | 'close_emergency'
    | 'explain_emergency'
    | 'run_action'
    | 'save_postmortem'
    | 'draft_postmortem',
  ids: string[],
  detail?: Record<string, unknown>,
) {
  if (ids.length === 0) return
  try {
    const { org } = await requireOrg()
    const rows = await services()
      .db.selectFrom('incident')
      .select(['id', 'project_id', 'kind', 'data'])
      .where('org_id', '=', org.id)
      .where('id', 'in', ids)
      .execute()
    for (const row of rows) {
      const data = (row.data ?? {}) as Record<string, unknown>
      const name =
        typeof data.name === 'string' && data.name ? `${data.name} (${row.kind})` : row.kind
      await audit(action, { id: row.id, name, projectId: row.project_id }, detail)
    }
  } catch (err) {
    warn(action, err)
  }
}
