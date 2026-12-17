import { getOrganizationSettings, listConnections, listEmailSenders } from '@octadash/db'
import { emailProvider } from '@octadash/integrations'
import { z } from 'zod'
import { services } from './context'
import {
  connectEmail,
  EMAIL_ERRORS,
  emailHookUrl,
  emailNeedsSecret,
  emailSecrets,
  loadEmail,
  removeEmail,
  setSender,
} from './email'
import { panelUrl, productsOf, type Tool } from './mcp-shared'

/**
 * E-mail: what Resend, Postmark and Amazon SES say about the e-mails the
 * products send, and the webhook connections with their senders. Reading
 * needs read on Product usage (it is about people getting in); the
 * connections need settings.
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`

async function emailConnections(orgId: string) {
  return (await listConnections(services().db, orgId)).filter((c) => emailProvider(c.integration))
}

async function oneConnection(orgId: string, chosen: unknown) {
  const all = await emailConnections(orgId)
  if (all.length === 0) throw new Error('No e-mail provider is connected yet: use connect_email.')
  const wanted = String(chosen ?? '')
    .trim()
    .toLowerCase()
  if (!wanted && all.length === 1) return all[0] as (typeof all)[number]
  const found = all.filter(
    (c) => c.id === wanted || c.name.toLowerCase() === wanted || c.integration === wanted,
  )
  if (found.length !== 1)
    throw new Error(
      `Name the connection. Connections: ${all.map((c) => `${c.name} (${c.id})`).join(', ')}.`,
    )
  return found[0] as (typeof all)[number]
}

const ratio = (part: number, whole: number, digits: number) =>
  whole > 0 ? Math.round((part / whole) * 100 * 10 ** digits) / 10 ** digits : null

export const EMAIL_TOOLS: Tool[] = [
  {
    name: 'email',
    needs: [['usage', 'read']],
    title: 'E-mail delivery',
    description:
      'What the e-mail providers (Resend, Postmark, Amazon SES) said about the e-mails of the products in a period: sent (null when only Postmark, which tells deliveries), delivered, bounced (hard and soft), spam complaints, failed, suppressed, delayed, unsubscribed, with bounce and complaint percents over what was sent. Each kind of e-mail (the provider tag: welcome, password reset...) apart, with when the last one was delivered, so a welcome or password e-mail that stopped arriving shows. Also the last problems (recipient domain only, never the address), the domains with most problems and each sender with its DKIM check. Providers suspend sending near 5% bounces or 0.1% complaints.',
    input: z.object({
      product: z.string().optional().describe('Only this product (slug or name).'),
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .optional()
        .describe('How far back, in days. 7 when left out.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const slugOf = new Map(all.map((p) => [p.id, p.slug]))
      const settings = await getOrganizationSettings(db, orgId)
      const days = (input.days as number | undefined) ?? 7
      const to = new Date()
      const from = new Date(to.getTime() - days * 86_400_000)
      const data = await loadEmail(
        orgId,
        scope.map((p) => p.id),
        { from, to, timeZone: settings.timeZone, bucket: days <= 2 ? 'hour' : 'day' },
        { problems: 20 },
      )
      const t = data.totals
      return {
        from: from.toISOString(),
        to: to.toISOString(),
        totals: {
          ...t,
          hardBouncePercent: ratio(t.hardBounced, t.base, 2),
          complaintPercent: ratio(t.complained, t.base, 3),
        },
        kinds: data.tags.map((k) => ({
          tag: k.tag || null,
          sent: k.sent,
          delivered: k.delivered,
          bounced: k.bounced,
          hardBounced: k.hardBounced,
          complained: k.complained,
          failed: k.failed,
          lastDeliveredAt: k.lastDeliveredAt?.toISOString() ?? null,
          lastProblemAt: k.lastProblemAt?.toISOString() ?? null,
        })),
        problems: data.problems.map((p) => ({
          at: p.at.toISOString(),
          type: p.type,
          bounce: p.bounce || null,
          tag: p.tag || null,
          subject: p.subject,
          recipientDomain: p.recipientDomain,
          detail: p.detail,
        })),
        problemDomains: data.domains,
        senders: data.senders.map((s) => ({
          connection: s.connectionId,
          sender: s.sender,
          name: s.name,
          product: s.projectId ? (slugOf.get(s.projectId) ?? null) : null,
          dkim: { selector: s.dkimSelector, status: s.dkimStatus, checkedAt: s.dkimCheckedAt },
        })),
        page: page(input.product ? `/p/${scope[0]?.slug}/email` : '/all/email'),
      }
    },
  },
  {
    name: 'email_connections',
    needs: [['settings', 'read']],
    title: 'E-mail connections',
    description:
      'The Resend, Postmark and Amazon SES webhook connections: address, whether the proof is set (Resend signing secret; Postmark password made by Octadash; Amazon SNS topic pinned at the first confirmation), last webhook, and each sender (domain, or Postmark server and stream) with its product and DKIM selector and check (ok, missing, weak). Secrets never show here: they are on the connection page.',
    input: z.object({}),
    async run(_input, { orgId }) {
      const { db } = services()
      const [connections, senders, { all }] = await Promise.all([
        emailConnections(orgId),
        listEmailSenders(db, orgId),
        productsOf(orgId, undefined),
      ])
      const slugOf = new Map(all.map((p) => [p.id, p.slug]))
      return {
        connections: connections.map((c) => ({
          id: c.id,
          name: c.name,
          provider: c.integration,
          webhookUrl: emailHookUrl(c),
          proofSet:
            emailProvider(c.integration)?.secretBy === 'certificate'
              ? emailSecrets(c).topic !== ''
              : !emailNeedsSecret(c),
          lastWebhook: c.webhook_at?.toISOString() ?? null,
          page: page(`/settings/integrations/${c.id}`),
          senders: senders
            .filter((s) => s.connectionId === c.id)
            .map((s) => ({
              sender: s.sender,
              name: s.name,
              product: s.projectId ? (slugOf.get(s.projectId) ?? null) : null,
              dkimSelector: s.dkimSelector,
              dkimSelectorBy: s.dkimSelectorBy,
              dkimStatus: s.dkimStatus,
              dkimDetail: s.dkimDetail || null,
              lastSeen: s.seenAt.toISOString(),
            })),
        })),
      }
    },
  },
  {
    name: 'connect_email',
    writes: true,
    needs: [['settings', 'write']],
    title: 'Connect an e-mail provider',
    description:
      "Makes the webhook address Resend, Postmark or Amazon SES sends e-mail events to. Read only: Octadash never sends e-mail. Resend: the person adds the webhook in Resend and pastes the signing secret on the connection's page (never in the chat). Postmark: Octadash makes a basic auth user and password, shown only on the page, which go in the webhook's Basic auth credentials. Amazon SES: an SNS topic gets the configuration set's events and an HTTPS subscription to the address; Octadash confirms it on its own and keeps only that topic. Each sender then shows up with its first webhook.",
    input: z.object({
      provider: z.enum(['resend', 'postmark', 'ses']),
      name: z
        .string()
        .max(80)
        .optional()
        .describe('A name for it; the provider name when left out.'),
    }),
    async run(input, { orgId }) {
      const result = await connectEmail(orgId, {
        provider: String(input.provider),
        name: input.name as string | undefined,
      })
      if (!result.ok) throw new Error(EMAIL_ERRORS[result.error])
      const connection = (await emailConnections(orgId)).find((c) => c.id === result.id)
      return {
        id: result.id,
        webhookUrl: connection ? emailHookUrl(connection) : null,
        page: page(`/settings/integrations/${result.id}`),
        next: 'Open the page: it has the steps at the provider and what to paste where.',
      }
    },
  },
  {
    name: 'set_email_sender',
    writes: true,
    needs: [['settings', 'write']],
    title: 'Set the product or DKIM selector of a sender',
    description:
      "Says which product a sender (a domain, or a Postmark server and stream) belongs to, and the DKIM selector of its domain when the provider's or the one seen in the e-mails is not the one in DNS, as the connection's page does. Past e-mail comes along. product null takes it away; selector null goes back to the one Octadash finds. Senders show up with their first webhook; see email_connections.",
    input: z.object({
      connection: z
        .string()
        .optional()
        .describe('The connection (id, name or provider); optional when there is only one.'),
      sender: z.string().min(1).describe('The sender, as email_connections lists it.'),
      product: z
        .string()
        .nullable()
        .optional()
        .describe('The product (name or slug), or null for none. Left out: unchanged.'),
      selector: z
        .string()
        .max(100)
        .nullable()
        .optional()
        .describe('The DKIM selector, or null to let Octadash find it. Left out: unchanged.'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection)
      const result = await setSender(orgId, connection.id, String(input.sender).trim(), {
        product: input.product === undefined ? undefined : (input.product as string | null),
        selector: input.selector === undefined ? undefined : (input.selector as string | null),
      })
      if (!result.ok) throw new Error(EMAIL_ERRORS[result.error])
      return { sender: input.sender, changed: true }
    },
  },
  {
    name: 'remove_email_connection',
    needs: [
      ['settings', 'write'],
      ['settings', 'delete'],
    ],
    deletes: true,
    title: 'Remove an e-mail connection',
    description:
      'Removes a Resend, Postmark or Amazon SES connection with its senders. Its webhook then gets 404; remove it at the provider too. The e-mail events already received stay.',
    input: z.object({
      connection: z.string().describe('The connection (id or name).'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.connection)
      const result = await removeEmail(orgId, connection.id)
      if (!result.ok) throw new Error(EMAIL_ERRORS[result.error])
      return { removed: connection.name }
    },
  },
]
