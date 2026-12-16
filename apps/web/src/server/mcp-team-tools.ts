import { AUDIT_ITEMS, auditActors, isAuditItem, listAudit, listProjects } from '@octadash/db'
import { z } from 'zod'
import { services } from './context'
import { panelUrl, slugOf, type Tool } from './mcp-shared'

/**
 * Working as a team: the audit log (who changed what). Reading it takes
 * settings, as the panel shows it to owners and admins only.
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const TEAM_TOOLS: Tool[] = [
  {
    name: 'audit_log',
    needs: [['settings', 'read']],
    title: 'Audit log',
    description:
      'Who changed what in the organization, newest first: rules, monitors, channels, members, keys and tokens, products and sources, emergencies taken or closed, issues resolved, exports. Each line says who (and whether through the panel, the MCP server or the API), when, the item, the action and its name. Filter by item, person, product or days; page with `before` (the `next` of the last answer). The full history downloads as CSV or NDJSON from `GET /api/v1/export/audit`.',
    input: z.object({
      item: z
        .enum(AUDIT_ITEMS)
        .optional()
        .describe('Only this kind of thing: monitor, channel, rule, member, key and so on.'),
      who: z.string().optional().describe('Only changes by this person: their name or e-mail.'),
      product: z.string().optional().describe('Only changes to this product: its slug or name.'),
      from: day.optional().describe('First day, 2026-12-01.'),
      to: day.optional().describe('Last day, included.'),
      before: z.string().optional().describe('The `next` of the previous answer, for older lines.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe('Lines to return, 50 by default.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const products = await listProjects(db, orgId)
      let projectId: string | null = null
      if (typeof input.product === 'string' && input.product.trim()) {
        const wanted = input.product.trim().toLowerCase()
        const found = products.find((p) => p.slug === wanted || p.name.toLowerCase() === wanted)
        if (!found) {
          throw new Error(
            `No product "${input.product}". Products: ${products.map((p) => p.slug).join(', ') || 'none yet'}.`,
          )
        }
        projectId = found.id
      }
      let actorId: string | null = null
      if (typeof input.who === 'string' && input.who.trim()) {
        const wanted = input.who.trim().toLowerCase()
        const people = await db
          .selectFrom('auth_member')
          .innerJoin('auth_user', 'auth_user.id', 'auth_member.userId')
          .select(['auth_user.id', 'auth_user.name', 'auth_user.email'])
          .where('auth_member.organizationId', '=', orgId)
          .execute()
        const actors = await auditActors(db, orgId)
        const found =
          people.find((p) => p.email.toLowerCase() === wanted || p.name.toLowerCase() === wanted)
            ?.id ?? actors.find((a) => a.name.toLowerCase() === wanted)?.actor_id
        if (!found) throw new Error(`No one named "${input.who}" in the log.`)
        actorId = found
      }
      const item = typeof input.item === 'string' && isAuditItem(input.item) ? input.item : null
      const from = typeof input.from === 'string' ? new Date(`${input.from}T00:00:00Z`) : null
      const to =
        typeof input.to === 'string'
          ? new Date(new Date(`${input.to}T00:00:00Z`).getTime() + 86_400_000)
          : null
      const { entries, next } = await listAudit(db, orgId, {
        item,
        actorId,
        projectId,
        from,
        to,
        before: typeof input.before === 'string' ? input.before : null,
        limit: typeof input.limit === 'number' ? input.limit : 50,
      })
      return {
        lines: entries.map((e) => ({
          at: e.at.toISOString(),
          who: e.actorName,
          via: e.via,
          item: e.item,
          action: e.action,
          name: e.targetName,
          product: e.projectId ? slugOf(products, e.projectId) : null,
          detail: e.detail,
        })),
        next,
        panel: page('/settings/audit'),
      }
    },
  },
]
