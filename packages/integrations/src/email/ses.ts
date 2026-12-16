import { createVerify } from 'node:crypto'
import {
  bareAddress,
  domainOf,
  eventKey,
  maskPersonal,
  obj,
  parseJson,
  short,
  str,
  when,
} from './shared'
import type {
  EmailEventType,
  EmailHookDeps,
  EmailHookEvent,
  EmailHookResult,
  EmailProvider,
} from './types'

/**
 * Amazon SES, through Amazon SNS: a configuration set publishes its events
 * (or an identity its notifications) to an SNS topic, and the topic sends
 * them to Octadash over HTTPS. SNS signs each message with an Amazon
 * certificate; Octadash checks the signature, confirms the subscription by
 * itself and pins the topic, so another topic cannot use the address.
 */

const TYPES: Record<string, EmailEventType> = {
  Send: 'sent',
  Delivery: 'delivered',
  DeliveryDelay: 'delayed',
  Bounce: 'bounced',
  Complaint: 'complained',
  Reject: 'failed',
  RenderingFailure: 'failed',
  Open: 'opened',
  Click: 'clicked',
  Subscription: 'unsubscribed',
}

/** Only Amazon's own certificates: https://sns.<region>.amazonaws.com/....pem. */
export function isSnsCertUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname) &&
      url.pathname.endsWith('.pem')
    )
  } catch {
    return false
  }
}

/** Only Amazon SNS's own confirmation addresses. */
export function isSnsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname)
    )
  } catch {
    return false
  }
}

/** The text SNS signed, per its documentation: these keys in this order, each "key\nvalue\n". */
export function snsSignedText(message: Record<string, unknown>): string {
  const type = str(message.Type)
  const keys =
    type === 'Notification'
      ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']
  let text = ''
  for (const key of keys) {
    if (key === 'Subject' && message.Subject === undefined) continue
    text += `${key}\n${str(message[key])}\n`
  }
  return text
}

const certificates = new Map<string, { pem: string; at: number }>()
const CERT_TTL_MS = 6 * 3600_000

async function certificate(url: string, deps: EmailHookDeps): Promise<string> {
  const cached = certificates.get(url)
  if (cached && Date.now() - cached.at < CERT_TTL_MS) return cached.pem
  const response = await deps.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`certificate answered ${response.status}`)
  const pem = await response.text()
  if (!/-----BEGIN (CERTIFICATE|PUBLIC KEY)-----/.test(pem)) throw new Error('not a certificate')
  certificates.set(url, { pem, at: Date.now() })
  return pem
}

function recipientsOf(
  type: string,
  message: Record<string, unknown>,
  mail: Record<string, unknown>,
) {
  const list = (value: unknown, field?: string) =>
    Array.isArray(value)
      ? value.map((v) => (field ? str(obj(v)[field]) : str(v))).filter(Boolean)
      : []
  if (type === 'Bounce') return list(obj(message.bounce).bouncedRecipients, 'emailAddress')
  if (type === 'Complaint') return list(obj(message.complaint).complainedRecipients, 'emailAddress')
  if (type === 'Delivery') return list(obj(message.delivery).recipients)
  if (type === 'DeliveryDelay')
    return list(obj(message.deliveryDelay).delayedRecipients, 'emailAddress')
  return list(mail.destination)
}

/** The detail SES gives for one recipient. */
function detailOf(type: string, message: Record<string, unknown>, recipient: string): string {
  if (type === 'Bounce') {
    const bounce = obj(message.bounce)
    const one = (Array.isArray(bounce.bouncedRecipients) ? bounce.bouncedRecipients : [])
      .map(obj)
      .find((r) => str(r.emailAddress) === recipient)
    return [str(bounce.bounceSubType), str(one?.diagnosticCode)].filter(Boolean).join(' · ')
  }
  if (type === 'Complaint') return str(obj(message.complaint).complaintFeedbackType)
  if (type === 'Reject') return str(obj(message.reject).reason)
  if (type === 'RenderingFailure') return str(obj(message.failure).errorMessage)
  if (type === 'DeliveryDelay') return str(obj(message.deliveryDelay).delayType)
  return ''
}

function tagOf(tags: unknown): string {
  const entries = Object.entries(obj(tags)).filter(([k]) => !k.startsWith('ses:'))
  const value = (v: unknown) => (Array.isArray(v) ? str(v[0]) : str(v))
  const category = entries.find(([k]) => k.toLowerCase() === 'category')
  const chosen = category ?? entries.find(([k]) => !/(^|_)id$/i.test(k) && !/user|email/i.test(k))
  return short(maskPersonal(chosen ? value(chosen[1]) : ''), 80)
}

/** d= and s= of each DKIM-Signature header SES kept. */
function dkimOf(mail: Record<string, unknown>): { domain: string; selector: string }[] {
  const headers = Array.isArray(mail.headers) ? mail.headers.map(obj) : []
  const out: { domain: string; selector: string }[] = []
  for (const header of headers) {
    if (str(header.name).toLowerCase() !== 'dkim-signature') continue
    const value = str(header.value)
    const domain = /(?:^|;)\s*d=([^;\s]+)/.exec(value)?.[1]?.toLowerCase() ?? ''
    const selector = /(?:^|;)\s*s=([^;\s]+)/.exec(value)?.[1] ?? ''
    // amazonses.com signs every message too; only the sender's own domain matters.
    if (domain && selector && domain !== 'amazonses.com') out.push({ domain, selector })
  }
  return out
}

export const ses: EmailProvider = {
  id: 'ses',
  name: 'Amazon SES',
  secretBy: 'certificate',
  senderWord: { en: 'domain', 'pt-BR': 'domínio' },
  dkimSelectors: [],
  guide: {
    url: 'https://docs.aws.amazon.com/ses/latest/dg/event-publishing-add-event-destination-sns.html',
    steps: [
      {
        en: 'In Amazon SNS, create a topic (Standard) and a subscription to it: protocol HTTPS, endpoint the URL below. Octadash confirms it by itself.',
        'pt-BR':
          'No Amazon SNS, crie um tópico (Standard) e uma assinatura nele: protocolo HTTPS, endpoint a URL abaixo. O Octadash confirma sozinho.',
      },
      {
        en: 'In Amazon SES › Configuration sets, open the set your e-mails use › Event destinations › Add destination: tick Sends, Deliveries, Delivery delays, Hard bounces, Complaints, Rejects and Subscriptions (Opens and Clicks if you track them), destination Amazon SNS, the topic above.',
        'pt-BR':
          'No Amazon SES › Configuration sets, abra o conjunto que seus e-mails usam › Event destinations › Add destination: marque Sends, Deliveries, Delivery delays, Hard bounces, Complaints, Rejects e Subscriptions (Opens e Clicks se você acompanha), destino Amazon SNS, o tópico acima.',
      },
      {
        en: 'To see each kind of e-mail apart, send them with a message tag named category ("welcome", "password-reset").',
        'pt-BR':
          'Para ver cada tipo de e-mail separado, envie com uma message tag chamada category ("welcome", "password-reset").',
      },
    ],
  },

  async verify({ body }, pinnedTopic, deps) {
    let message: Record<string, unknown>
    try {
      message = parseJson(body)
    } catch {
      return false
    }
    const certUrl = str(message.SigningCertURL)
    const signature = str(message.Signature)
    if (!isSnsCertUrl(certUrl) || !signature) return false
    if (pinnedTopic && str(message.TopicArn) !== pinnedTopic) return false
    try {
      const pem = await certificate(certUrl, deps)
      const algorithm = str(message.SignatureVersion) === '2' ? 'RSA-SHA256' : 'RSA-SHA1'
      return createVerify(algorithm)
        .update(snsSignedText(message), 'utf8')
        .verify(pem, signature, 'base64')
    } catch {
      return false
    }
  },

  parse({ body, received }): EmailHookResult {
    const envelope = parseJson(body)
    const kind = str(envelope.Type)
    if (kind === 'SubscriptionConfirmation') {
      const url = str(envelope.SubscribeURL)
      if (!isSnsUrl(url)) return { kind: 'other', event: kind }
      return { kind: 'confirm', event: kind, url, topic: str(envelope.TopicArn) }
    }
    if (kind !== 'Notification') return { kind: 'other', event: kind }
    const message = parseJson(str(envelope.Message))
    const name = str(message.eventType) || str(message.notificationType)
    let type = TYPES[name]
    if (name === 'Subscription') {
      const prefs = obj(obj(message.subscription).newTopicPreferences)
      if (prefs.unsubscribeAll !== true) type = undefined
    }
    if (!type) return { kind: 'other', event: name || kind }
    const mail = obj(message.mail)
    const from = bareAddress(str(mail.source))
    const domain = domainOf(from)
    if (!domain) return { kind: 'other', event: name }
    const section = obj(
      message[name.charAt(0).toLowerCase() + name.slice(1)] ??
        (name === 'RenderingFailure' ? message.failure : undefined),
    )
    const at = when(section.timestamp ?? mail.timestamp, received)
    const bounceType = str(obj(message.bounce).bounceType)
    const messageId = str(mail.messageId)
    const recipients = recipientsOf(name, message, mail)
    const events: EmailHookEvent[] = (recipients.length > 0 ? recipients : ['']).map(
      (recipient) => ({
        key: eventKey('ses', str(envelope.MessageId), recipient),
        messageId,
        type: type as EmailEventType,
        at,
        sender: { id: domain, name: domain },
        from,
        recipient,
        subject: short(maskPersonal(str(obj(mail.commonHeaders).subject), [from]), 200),
        tag: tagOf(mail.tags),
        bounce: type === 'bounced' ? (bounceType === 'Permanent' ? 'hard' : 'soft') : '',
        detail: short(maskPersonal(detailOf(name, message, recipient))),
      }),
    )
    return { kind: 'events', event: name, events, dkim: dkimOf(mail) }
  },
}
