import {
  AUDIT_ITEMS,
  auditActors,
  COMMENT_MAX,
  deleteIssueComment,
  EMAIL,
  findEmailChannel,
  getPersonSettings,
  isAuditItem,
  listAudit,
  listIssueComments,
  listPersonalChannels,
  listProjects,
  PERSON_TOPICS,
  type PersonTopic,
  savePersonSettings,
} from '@octadash/db'
import { z } from 'zod'
import { authorOf, commentOnIssue, mentionIdsOf } from './comments'
import { services } from './context'
import { panelUrl, slugOf, type Tool } from './mcp-shared'

/**
 * Working as a team: the audit log (who changed what), and what reaches each
 * person. Reading the log takes settings, as the panel shows it to owners and
 * admins only; notifications are the token owner's own.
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
  {
    name: 'my_notifications',
    needs: [['settings', 'read']],
    title: 'My notifications',
    description:
      "What reaches the person who owns this token, and where, on top of the team's channels: per topic (emergency, signal, notice = new issue, summary = daily summary, mention = someone mentioned them in a comment, page = the on-call schedule called them), the destinations: `email` (their account's address, sent through the organization's e-mail channel) or the names of their own channels. Also which products (null: all). Their own channels are listed with their ids.",
    input: z.object({}),
    async run(_input, { orgId, userId }) {
      const { db } = services()
      const [settings, channels, products, mailer] = await Promise.all([
        getPersonSettings(db, orgId, userId),
        listPersonalChannels(db, orgId, userId),
        listProjects(db, orgId),
        findEmailChannel(db, orgId),
      ])
      const nameOf = (d: string) =>
        d === EMAIL ? EMAIL : (channels.find((c) => c.id === d)?.name ?? d)
      return {
        topics: Object.fromEntries(
          PERSON_TOPICS.map((topic) => [topic, settings.routes[topic].map(nameOf)]),
        ),
        products: settings.projectIds?.map((id) => slugOf(products, id)) ?? null,
        channels: channels.map((c) => ({
          id: c.id,
          name: c.name,
          integration: c.integration,
          enabled: c.enabled,
        })),
        emailWorks: mailer !== null,
        ...(mailer
          ? {}
          : { emailNote: 'No e-mail channel in the organization: e-mail is not sent.' }),
        panel: page('/settings/notifications'),
      }
    },
  },
  {
    name: 'set_my_notifications',
    needs: [['settings', 'write']],
    writes: true,
    title: 'Set my notifications',
    description:
      'Chooses what reaches the person who owns this token, and where. `topics` maps a topic (emergency, signal, notice, summary, mention, page) to destinations: `email` or the name or id of one of their own channels (from my_notifications); an empty list turns the topic off for them. Topics left out keep their choice. `products` limits it to some products (slugs), or `all`. Adding an own channel (a Telegram chat, a webhook) needs a secret, so it is done in the panel: answer with the `panel` link from my_notifications.',
    input: z.object({
      topics: z
        .record(z.enum(PERSON_TOPICS), z.array(z.string()))
        .optional()
        .describe('Topic to destinations, for example {"emergency": ["email", "My Telegram"]}.'),
      products: z
        .union([z.literal('all'), z.array(z.string())])
        .optional()
        .describe('Product slugs or names, or "all".'),
    }),
    async run(input, { orgId, userId }) {
      const { db } = services()
      const [settings, channels, products] = await Promise.all([
        getPersonSettings(db, orgId, userId),
        listPersonalChannels(db, orgId, userId),
        listProjects(db, orgId),
      ])
      const topics = (input.topics ?? {}) as Partial<Record<PersonTopic, string[]>>
      for (const [topic, destinations] of Object.entries(topics) as [PersonTopic, string[]][]) {
        settings.routes[topic] = destinations.map((d) => {
          const wanted = d.trim().toLowerCase()
          if (wanted === EMAIL || wanted === 'e-mail') return EMAIL
          const found = channels.find((c) => c.id === d.trim() || c.name.toLowerCase() === wanted)
          if (!found) {
            throw new Error(
              `No channel of yours named "${d}". Yours: ${channels.map((c) => c.name).join(', ') || 'none yet'}. Add one at ${page('/settings/notifications')}.`,
            )
          }
          return found.id
        })
      }
      if (input.products === 'all') settings.projectIds = null
      else if (Array.isArray(input.products)) {
        settings.projectIds = input.products.map((name) => {
          const wanted = String(name).trim().toLowerCase()
          const found = products.find((p) => p.slug === wanted || p.name.toLowerCase() === wanted)
          if (!found) throw new Error(`No product "${name}".`)
          return found.id
        })
      }
      await savePersonSettings(db, orgId, userId, settings)
      return { saved: true, panel: page('/settings/notifications') }
    },
  },
  {
    name: 'list_comments',
    needs: [['errors', 'read']],
    title: 'Comments on an error issue',
    description:
      'The comments on an error issue, oldest first: who wrote each, when, the text and whom it mentioned.',
    input: z.object({ issue: z.string().uuid().describe('The issue id, from list_issues.') }),
    async run(input, { orgId }) {
      const comments = await listIssueComments(services().db, orgId, String(input.issue))
      return {
        comments: comments.map((c) => ({
          id: c.id,
          at: c.at.toISOString(),
          who: c.authorName,
          text: c.body,
          mentioned: c.mentions.map((m) => m.name),
        })),
      }
    },
  },
  {
    name: 'add_comment',
    needs: [['errors', 'write']],
    writes: true,
    title: 'Comment on an error issue',
    description:
      'Adds a comment to an error issue, as the person who approved this app. `mention` names members (name or e-mail, from `organization`) who should hear about it; "@Ana" in the text works too. They get it as they chose in Notifications, by e-mail by default.',
    input: z.object({
      issue: z.string().uuid().describe('The issue id, from list_issues.'),
      comment: z.string().min(1).max(COMMENT_MAX),
      mention: z.array(z.string()).optional().describe('Members to tell: names or e-mails.'),
    }),
    async run(input, { orgId, userId }) {
      const body = String(input.comment).trim()
      if (!body) throw new Error('Write the comment.')
      const added = await commentOnIssue({
        orgId,
        author: await authorOf(userId),
        issueId: String(input.issue),
        body,
        mentionIds: await mentionIdsOf(orgId, input.mention as string[] | undefined),
      })
      if (!added) throw new Error('No such issue.')
      return {
        id: added.comment.id,
        mentioned: added.mentioned.map((m) => m.name),
        panel: added.product ? page(`/p/${added.product.slug}/errors/${input.issue}`) : null,
      }
    },
  },
  {
    name: 'delete_comment',
    needs: [
      ['errors', 'write'],
      ['errors', 'delete'],
    ],
    deletes: true,
    title: 'Delete a comment',
    description:
      'Deletes a comment from an error issue: one the person who approved this app wrote, or any comment when they are an owner or admin.',
    input: z.object({ comment: z.string().uuid().describe('The comment id, from list_comments.') }),
    async run(input, { orgId, userId }) {
      const { db } = services()
      const member = await db
        .selectFrom('auth_member')
        .select('role')
        .where('organizationId', '=', orgId)
        .where('userId', '=', userId)
        .executeTakeFirst()
      const manager = (member?.role ?? '')
        .split(',')
        .some((r) => ['owner', 'admin'].includes(r.trim()))
      const gone = await deleteIssueComment(db, orgId, String(input.comment), userId, manager)
      if (!gone) throw new Error('No such comment of yours.')
      return { id: gone.id, deleted: true }
    },
  },
]
