import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  createConnection,
  deleteConnection,
  type EmailSenderKey,
  type EmailSenderRow,
  emailByTag,
  emailProblemDomains,
  emailProblems,
  emailSeries,
  emailTotals,
  getConnection,
  listEmailSenders,
  listProjects,
  markConnection,
  setEmailSenderProduct,
  setEmailSenderSelector,
  updateConnection,
} from '@octadash/db'
import { type EmailProvider, emailProvider } from '@octadash/integrations'
import { services } from './context'

/**
 * E-mail sent by the products, from the providers' webhooks (Resend,
 * Postmark, Amazon SES): one connection per webhook, its senders each with a
 * product, and the reads of the E-mail page and the MCP tools.
 */

export type EmailError = 'provider' | 'notFound' | 'product' | 'secret' | 'sender' | 'selector'

export type EmailResult<T = object> = ({ ok: true } & T) | { ok: false; error: EmailError }

/** What each failure means, for a person or an AI app. */
export const EMAIL_ERRORS: Record<EmailError, string> = {
  provider: 'Only Resend, Postmark and Amazon SES send e-mail events by webhook.',
  notFound: 'No such e-mail connection.',
  product: 'No such product.',
  secret: 'Paste the whole signing secret Resend shows for the webhook (it starts with whsec_).',
  sender: 'No such sender on this connection yet: it shows up with its first webhook.',
  selector: 'A DKIM selector is one DNS label: letters, digits, dots, dashes and underscores.',
}

/** The webhook address of a connection: /hooks/email/<provider>/<token>. */
export function emailHookUrl(connection: { integration: string; webhook_token: string }) {
  const base = services().env.OCTADASH_URL.replace(/\/$/, '')
  return `${base}/hooks/email/${connection.integration}/${connection.webhook_token}`
}

/** What the connection keeps: the signing secret or password, and the SNS topic it pinned. */
export function emailSecrets(row: { secrets: string }): { secret: string; topic: string } {
  const stored = JSON.parse(row.secrets || '{}') as Record<string, string>
  const open = (value: string | undefined) => {
    if (!value) return ''
    try {
      return decryptSecret(value, services().env.OCTADASH_SECRET)
    } catch {
      return ''
    }
  }
  return { secret: open(stored.webhookSecret), topic: open(stored.topic) }
}

/** Keeps the Amazon SNS topic the first confirmed subscription came from. */
export async function pinEmailTopic(orgId: string, id: string, topic: string) {
  const { db, env } = services()
  const connection = await getConnection(db, orgId, id)
  if (!connection) return
  const stored = JSON.parse(connection.secrets || '{}') as Record<string, string>
  stored.topic = encryptSecret(topic, env.OCTADASH_SECRET)
  await updateConnection(db, orgId, id, {
    secrets: JSON.stringify(stored),
    keyHint: topic.slice(-4),
  })
}

/** An e-mail connection (Resend, Postmark, SES) of the organization, or null. */
export async function emailConnection(orgId: string, id: string) {
  const connection = await getConnection(services().db, orgId, id)
  return connection && emailProvider(connection.integration) ? connection : null
}

export function providerOf(connection: { integration: string }): EmailProvider | undefined {
  return emailProvider(connection.integration)
}

/** True while the connection still waits for something from the person (Resend's secret). */
export function emailNeedsSecret(connection: { integration: string; secrets: string }) {
  return providerOf(connection)?.secretBy === 'provider' && !emailSecrets(connection).secret
}

/**
 * "Connect": makes the webhook address. Postmark gets the password
 * Octadash makes; Resend's secret is pasted later; Amazon SNS proves itself
 * with its certificate.
 */
export async function connectEmail(
  orgId: string,
  input: { provider: string; name?: string },
): Promise<EmailResult<{ id: string }>> {
  const provider = emailProvider(input.provider)
  if (!provider) return { ok: false, error: 'provider' }
  const { db, env } = services()
  const secret = provider.secretBy === 'octadash' ? randomBytes(24).toString('base64url') : ''
  const connection = await createConnection(db, orgId, randomUUID(), {
    integration: provider.id,
    name: input.name?.trim().slice(0, 80) || provider.name,
    secrets: JSON.stringify(
      secret ? { webhookSecret: encryptSecret(secret, env.OCTADASH_SECRET) } : {},
    ),
    keyHint: secret.slice(-4),
    webhookToken: randomBytes(16).toString('hex'),
  })
  await markConnection(db, connection.id, { status: 'importing' })
  return { ok: true, id: connection.id }
}

/** "Paste the signing secret" (Resend). */
export async function setEmailSecret(
  orgId: string,
  id: string,
  secret: string,
): Promise<EmailResult> {
  const connection = await emailConnection(orgId, id)
  if (!connection || providerOf(connection)?.secretBy !== 'provider')
    return { ok: false, error: 'notFound' }
  const value = secret.trim()
  if (!/^whsec_[A-Za-z0-9+/=]{16,200}$/.test(value)) return { ok: false, error: 'secret' }
  const { db, env } = services()
  await updateConnection(db, orgId, id, {
    secrets: JSON.stringify({ webhookSecret: encryptSecret(value, env.OCTADASH_SECRET) }),
    keyHint: value.slice(-4),
  })
  return { ok: true }
}

/** A product of the organization by id, slug or name. */
async function findProduct(orgId: string, product: string) {
  const wanted = product.trim().toLowerCase()
  return (await listProjects(services().db, orgId)).find(
    (p) => p.id === product || p.slug === wanted || p.name.toLowerCase() === wanted,
  )
}

/**
 * "This is <product>'s" for a sender, and its DKIM selector when a person
 * types one. `product` null leaves it with nobody; undefined keeps it.
 */
export async function setSender(
  orgId: string,
  connectionId: string,
  sender: string,
  change: { product?: string | null; selector?: string | null },
): Promise<EmailResult<{ projectId: string | null }>> {
  const connection = await emailConnection(orgId, connectionId)
  if (!connection) return { ok: false, error: 'notFound' }
  const { db } = services()
  const exists = (await listEmailSenders(db, orgId, { connectionIds: [connectionId] })).find(
    (s) => s.sender === sender,
  )
  if (!exists) return { ok: false, error: 'sender' }
  let projectId = exists.projectId
  if (change.product !== undefined) {
    projectId = null
    if (change.product) {
      const found = await findProduct(orgId, change.product)
      if (!found) return { ok: false, error: 'product' }
      projectId = found.id
    }
    await setEmailSenderProduct(db, orgId, connectionId, sender, projectId)
  }
  if (change.selector !== undefined) {
    const selector = change.selector?.trim() || null
    if (selector && !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(selector))
      return { ok: false, error: 'selector' }
    await setEmailSenderSelector(db, orgId, connectionId, sender, selector)
  }
  return { ok: true, projectId }
}

/** "Remove": the connection and its senders. Events already received stay in ClickHouse. */
export async function removeEmail(orgId: string, id: string): Promise<EmailResult> {
  const connection = await emailConnection(orgId, id)
  if (!connection) return { ok: false, error: 'notFound' }
  await deleteConnection(services().db, orgId, id)
  return { ok: true }
}

/** The senders of some products: what every read of their e-mail goes by. */
export async function sendersOf(orgId: string, projectIds: string[]): Promise<EmailSenderRow[]> {
  return listEmailSenders(services().db, orgId, { projectIds })
}

export interface EmailPage {
  senders: EmailSenderRow[]
  totals: Awaited<ReturnType<typeof emailTotals>>
  series: Awaited<ReturnType<typeof emailSeries>>
  tags: Awaited<ReturnType<typeof emailByTag>>
  problems: Awaited<ReturnType<typeof emailProblems>>
  domains: Awaited<ReturnType<typeof emailProblemDomains>>
}

/** Everything the E-mail page shows for some products and a period. */
export async function loadEmail(
  orgId: string,
  projectIds: string[],
  period: { from: Date; to: Date; timeZone: string; bucket: 'hour' | 'day' },
  options: { problems?: number } = {},
): Promise<EmailPage> {
  const { clickhouse } = services()
  const senders = await sendersOf(orgId, projectIds)
  const keys: EmailSenderKey[] = senders.map((s) => ({
    connectionId: s.connectionId,
    sender: s.sender,
  }))
  const scope = { orgId, senders: keys, from: period.from, to: period.to }
  const [totals, series, tags, problems, domains] = await Promise.all([
    emailTotals(clickhouse, scope),
    emailSeries(clickhouse, { ...scope, timeZone: period.timeZone, bucket: period.bucket }),
    emailByTag(clickhouse, scope),
    emailProblems(clickhouse, { ...scope, limit: options.problems ?? 30 }),
    emailProblemDomains(clickhouse, scope),
  ])
  return { senders, totals, series, tags, problems, domains }
}
