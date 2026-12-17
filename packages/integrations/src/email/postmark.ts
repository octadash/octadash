import { timingSafeEqual } from 'node:crypto'
import { bareAddress, eventKey, maskPersonal, parseJson, short, str, when } from './shared'
import type { EmailEventType, EmailHookEvent, EmailHookResult, EmailProvider } from './types'

/**
 * Postmark, by a webhook per server and message stream (Servers › the
 * server › the stream › Webhooks). Postmark does not sign webhooks; it sends
 * the basic auth credentials set on the webhook, so Octadash makes a
 * password and the person pastes it there, with the user name `octadash`.
 */

/** Bounce types that mean the address will not take mail again. */
const HARD = new Set([
  'HardBounce',
  'BadEmailAddress',
  'Blocked',
  'ManuallyDeactivated',
  'DMARCPolicy',
])
/** Bounce records that are not a failed delivery. */
const NOT_BOUNCES = new Set([
  'AutoResponder',
  'AddressChange',
  'Subscribe',
  'OpenRelayTest',
  'ChallengeVerification',
])

export const POSTMARK_USER = 'octadash'

export function basicAuthMatches(headers: Headers, user: string, secret: string): boolean {
  const given = headers.get('authorization') ?? ''
  if (!secret || !given.startsWith('Basic ')) return false
  const expected = Buffer.from(`${user}:${secret}`, 'utf8')
  const sent = Buffer.from(given.slice(6).trim(), 'base64')
  return sent.length === expected.length && timingSafeEqual(sent, expected)
}

export const postmark: EmailProvider = {
  id: 'postmark',
  name: 'Postmark',
  secretBy: 'octadash',
  senderWord: { en: 'server and stream', 'pt-BR': 'servidor e stream' },
  dkimSelectors: [],
  guide: {
    url: 'https://postmarkapp.com/developer/webhooks/webhooks-overview',
    steps: [
      {
        en: 'In Postmark, open the server › the message stream (outbound, broadcasts) › Webhooks › Add webhook, and paste the endpoint URL below.',
        'pt-BR':
          'No Postmark, abra o servidor › o message stream (outbound, broadcasts) › Webhooks › Add webhook e cole a URL abaixo.',
      },
      {
        en: 'In "Add basic auth credentials", use the user name octadash and the password shown here.',
        'pt-BR': 'Em "Add basic auth credentials", use o usuário octadash e a senha mostrada aqui.',
      },
      {
        en: 'Tick Delivery, Bounce, Spam complaint and Subscription change (Open and Click if you track them), then save. Repeat for each stream.',
        'pt-BR':
          'Marque Delivery, Bounce, Spam complaint e Subscription change (Open e Click se você acompanha) e salve. Repita em cada stream.',
      },
      {
        en: 'To see each kind of e-mail apart, send them with a Tag ("welcome", "password-reset").',
        'pt-BR':
          'Para ver cada tipo de e-mail separado, envie com uma Tag ("welcome", "password-reset").',
      },
    ],
  },

  async verify({ headers }, secret) {
    return basicAuthMatches(headers, POSTMARK_USER, secret)
  },

  parse({ body, received }): EmailHookResult {
    const record = parseJson(body)
    const kind = str(record.RecordType)
    const bounceType = str(record.Type)
    let type: EmailEventType | null = null
    if (kind === 'Delivery') type = 'delivered'
    else if (kind === 'SpamComplaint') type = 'complained'
    else if (kind === 'Open') type = 'opened'
    else if (kind === 'Click') type = 'clicked'
    else if (kind === 'Bounce') {
      if (bounceType === 'SpamComplaint' || bounceType === 'SpamNotification') type = 'complained'
      else if (bounceType === 'Unsubscribe') type = 'unsubscribed'
      else if (!NOT_BOUNCES.has(bounceType)) type = 'bounced'
    } else if (kind === 'SubscriptionChange') {
      // Bounces and complaints that suppress an address already came as their own record.
      if (record.SuppressSending === true && str(record.SuppressionReason) === 'ManualSuppression')
        type = 'unsubscribed'
    }
    if (!type) return { kind: 'other', event: bounceType ? `${kind}:${bounceType}` : kind }
    const server = str(record.ServerID)
    const stream = str(record.MessageStream) || 'outbound'
    const from = bareAddress(str(record.From))
    const recipient = str(record.Recipient) || str(record.Email)
    const at = when(
      record.DeliveredAt ?? record.BouncedAt ?? record.ReceivedAt ?? record.ChangedAt,
      received,
    )
    const messageId = str(record.MessageID)
    const event: EmailHookEvent = {
      key: str(record.ID)
        ? eventKey('postmark', str(record.ID))
        : eventKey('postmark', kind, messageId, recipient, at.toISOString()),
      messageId,
      type,
      at,
      sender: { id: `${server}/${stream}`, name: `Server ${server} · ${stream}` },
      from,
      recipient,
      subject: short(maskPersonal(str(record.Subject), [from]), 200),
      tag: short(maskPersonal(str(record.Tag)), 80),
      bounce: type === 'bounced' ? (HARD.has(bounceType) ? 'hard' : 'soft') : '',
      detail:
        type === 'bounced' || type === 'complained'
          ? short(
              maskPersonal(
                [str(record.Description), str(record.Details)].filter(Boolean).join(' · '),
              ),
            )
          : '',
    }
    return server
      ? { kind: 'events', event: kind, events: [event] }
      : { kind: 'other', event: kind }
  },
}
