import { type ActionRunVia, actionToRun, finishActionRun, startActionRun } from '@octadash/db'
import { scrubSecret as scrub } from '@/lib/actions'
import { services } from './context'

/** How long an action's address has to answer. */
const ACTION_TIMEOUT_MS = 15_000

export type ActionResult =
  { ok: boolean; status: number | null; detail: string } | { refused: 'notFound' | 'recent' }

/**
 * Runs one safe action on an emergency, as the person who asked: one request
 * to the address the owner set up, never followed to another address, its
 * answer kept (without the secret) in the emergency's history. The caller
 * checks who may run it and that the emergency is theirs to see.
 */
export async function runEmergencyAction(input: {
  orgId: string
  actionId: string
  incident: { id: string; project_id: string }
  userId: string
  via: ActionRunVia
}): Promise<ActionResult> {
  const { db, env } = services()
  const action = await actionToRun(db, input.orgId, input.actionId, env.OCTADASH_SECRET)
  if (!action || action.project_id !== input.incident.project_id) return { refused: 'notFound' }
  const runId = await startActionRun(db, {
    orgId: input.orgId,
    actionId: action.id,
    actionName: action.name,
    incidentId: input.incident.id,
    userId: input.userId,
    via: input.via,
  })
  if (!runId) return { refused: 'recent' }
  const headers: Record<string, string> = { 'user-agent': 'Octadash', accept: '*/*' }
  if (action.header_name && action.header_value) headers[action.header_name] = action.header_value
  if (action.body) headers['content-type'] = 'application/json'
  let result: { ok: boolean; status: number | null; detail: string }
  try {
    const response = await fetch(action.url, {
      method: action.method,
      headers,
      body: action.method === 'GET' ? undefined : (action.body ?? undefined),
      redirect: 'manual',
      signal: AbortSignal.timeout(ACTION_TIMEOUT_MS),
    })
    const text = (await response.text().catch(() => '')).slice(0, 2000)
    result = {
      ok: response.ok,
      status: response.status,
      detail: scrub(text.replace(/\s+/g, ' ').trim(), action.header_value).slice(0, 500),
    }
  } catch (err) {
    const message =
      err instanceof Error
        ? err.name === 'TimeoutError'
          ? `No answer in ${ACTION_TIMEOUT_MS / 1000} s`
          : err.message
        : String(err)
    result = { ok: false, status: null, detail: scrub(message, action.header_value) }
  }
  await finishActionRun(db, runId, result)
  return result
}
