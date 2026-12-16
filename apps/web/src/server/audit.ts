import {
  AUDIT_ACTIONS,
  type AuditAction,
  isAuditAction,
  listProjects,
  recordAudit,
} from '@octadash/db'
import { services } from './context'
import type { McpContext, Tool } from './mcp-shared'

/**
 * The audit log's two doors: `audit()` (audit-panel.ts) for a change made in
 * the panel, by the signed-in person, and `withAudit()` around every MCP tool
 * that changes something, which the REST API runs too. A change is never
 * undone because its line could not be written: the failure goes to the
 * server log.
 */

export interface AuditTarget {
  id?: string | null
  name?: string | null
  projectId?: string | null
}

export function warn(action: string, err: unknown) {
  console.error(`audit: ${action} not recorded`, err instanceof Error ? err.message : err)
}

/** The fields a tool's input names its target by, in the order they are tried. */
const NAME_KEYS = [
  'name',
  'title',
  'monitor',
  'channel',
  'group',
  'source',
  'search',
  'funnel',
  'alert',
  'event',
  'connection',
  'account',
  'expense',
  'issue',
  'service',
  'domain',
  'location',
  'product',
] as const

const ID_KEYS = ['id', 'issue', 'incident', 'monitor', 'channel'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function firstText(input: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

/** What a tool's call changed, read from its input and answer. */
export async function toolTarget(
  orgId: string,
  input: Record<string, unknown>,
  result: unknown,
): Promise<AuditTarget> {
  let projectId: string | null = null
  const chosen = typeof input.product === 'string' ? input.product.trim().toLowerCase() : ''
  if (chosen) {
    const all = await listProjects(services().db, orgId)
    projectId =
      all.find((p) => p.slug === chosen || p.name.toLowerCase() === chosen || p.id === chosen)
        ?.id ?? null
  }
  const answer = result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
  const fromInput = firstText(input, ID_KEYS)
  const id =
    (typeof answer.id === 'string' && answer.id) ||
    (fromInput && UUID.test(fromInput) ? fromInput : null)
  return { id: id || null, name: firstText(input, NAME_KEYS), projectId }
}

/** Keeps one line for a tool call that changed something. */
export async function auditToolCall(
  name: string,
  input: Record<string, unknown>,
  result: unknown,
  ctx: McpContext,
) {
  if (!isAuditAction(name)) return
  try {
    const target = await toolTarget(ctx.orgId, input, result)
    await recordAudit(services().db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      via: ctx.via ?? 'mcp',
      tokenId: ctx.tokenId ?? null,
      action: name,
      targetId: target.id,
      targetName: target.name,
      projectId: target.projectId,
      detail: input,
    })
  } catch (err) {
    warn(name, err)
  }
}

/** Every tool that writes or deletes, wrapped so a successful call leaves its line. */
export function withAudit(tools: Tool[]): Tool[] {
  return tools.map((tool) =>
    tool.writes || tool.deletes
      ? {
          ...tool,
          async run(input, ctx) {
            const result = await tool.run(input, ctx)
            await auditToolCall(tool.name, input, result, ctx)
            return result
          },
        }
      : tool,
  )
}

/** The item and verb of an action, for screens that read raw names. */
export const auditOf = (action: string) => (isAuditAction(action) ? AUDIT_ACTIONS[action] : null)
