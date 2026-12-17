import { createHash } from 'node:crypto'
import {
  connectionByToken,
  type EmailEventRow,
  insertEmailEvents,
  markConnection,
  noteEmailSender,
  toClickHouseTime,
} from '@octadash/db'
import {
  EmailHookBodyError,
  emailProvider,
  maskEmailText,
  recipientOf,
} from '@octadash/integrations'
import { services } from '@/server/context'
import { emailSecrets, pinEmailTopic } from '@/server/email'

/** A batch of e-mail events this large is not one webhook; providers send a few kB. */
const MAX_BODY = 1024 * 1024

/**
 * E-mail webhooks: /hooks/email/<resend|postmark|ses>/<token>. The token
 * finds the organization's connection; the provider's proof (Resend's
 * signature, Postmark's basic auth password, Amazon's certificate on an SNS
 * message from the pinned topic) shows it came from there. Each event is
 * kept per recipient with the address turned into its domain and a hash;
 * each sender it names is listed so a person gives it its product. When
 * storing fails the answer is 500, so the provider sends it again.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ provider: string; token: string }> },
) {
  const { provider: id, token } = await params
  const provider = emailProvider(id)
  if (!provider || !/^[a-f0-9]{32,64}$/.test(token)) return new Response(null, { status: 404 })
  const { db, clickhouse, env } = services()
  const connection = await connectionByToken(db, provider.id, token)
  if (!connection) return new Response(null, { status: 404 })

  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > MAX_BODY) return Response.json({ error: 'too large' }, { status: 413 })
  const received = new Date()
  const body = await request.text()
  if (body.length > MAX_BODY) return Response.json({ error: 'too large' }, { status: 413 })
  const { secret, topic } = emailSecrets(connection)
  if (provider.secretBy === 'provider' && !secret) {
    return Response.json(
      { error: `paste ${provider.name}'s signing secret in Octadash first` },
      { status: 401 },
    )
  }
  const input = { body, headers: request.headers, received }
  const proof = provider.secretBy === 'certificate' ? topic : secret
  if (!(await provider.verify(input, proof, { fetch })))
    return Response.json({ error: 'bad signature' }, { status: 401 })

  try {
    const result = provider.parse(input)
    if (result.kind === 'confirm') {
      // Amazon SNS: open the confirmation address once and pin its topic.
      const answer = await fetch(result.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      })
      if (!answer.ok) return Response.json({ error: 'could not confirm' }, { status: 502 })
      await pinEmailTopic(connection.org_id, connection.id, result.topic)
      await markConnection(db, connection.id, {
        status: 'ok',
        lastError: null,
        webhookAt: received,
      })
      return Response.json({ confirmed: true })
    }
    if (result.kind === 'other') {
      await markConnection(db, connection.id, { status: 'ok', webhookAt: received })
      return Response.json({ received: true, kept: false, event: result.event }, { status: 202 })
    }

    const salt = createHash('sha256')
      .update(`${env.OCTADASH_SECRET}:email:${connection.org_id}`)
      .digest('hex')
    const senders = new Map(result.events.map((e) => [e.sender.id, e]))
    for (const [sender, event] of senders) {
      const domain = provider.id === 'postmark' ? undefined : sender
      const seen = result.dkim?.find((d) => d.domain === sender)
      await noteEmailSender(db, {
        orgId: connection.org_id,
        connectionId: connection.id,
        sender,
        name: event.sender.name,
        domain,
        dkim: seen
          ? { selector: seen.selector, by: 'seen' }
          : provider.dkimSelectors[0] && domain
            ? { selector: provider.dkimSelectors[0], by: 'provider' }
            : null,
      })
    }
    const masked = maskEmailText(body)
    const rows: EmailEventRow[] = result.events.map((event, index) => {
      const recipient = recipientOf(event.recipient, salt)
      return {
        org_id: connection.org_id,
        connection_id: connection.id,
        provider: provider.id,
        key: event.key,
        message_id: event.messageId.slice(0, 300),
        type: event.type,
        at: toClickHouseTime(event.at),
        received_at: toClickHouseTime(received),
        sender: event.sender.id.slice(0, 300),
        from_address: event.from.slice(0, 300),
        recipient_domain: recipient.domain.slice(0, 200),
        recipient_hash: recipient.hash,
        subject: event.subject,
        tag: event.tag,
        bounce: event.bounce,
        detail: event.detail,
        body: index === 0 ? masked : '',
      }
    })
    await insertEmailEvents(clickhouse, rows)
    await markConnection(db, connection.id, { status: 'ok', lastError: null, webhookAt: received })
    return Response.json({ received: true, events: rows.length })
  } catch (err) {
    if (err instanceof EmailHookBodyError)
      return Response.json({ error: 'expected the provider JSON' }, { status: 400 })
    console.error('e-mail webhook failed', {
      provider: provider.id,
      connection: connection.id,
      err,
    })
    return Response.json({ error: 'could not store it; send it again' }, { status: 500 })
  }
}
