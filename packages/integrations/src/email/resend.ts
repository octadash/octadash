import { createHmac, timingSafeEqual } from 'node:crypto'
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
import type { EmailEventType, EmailHookEvent, EmailHookResult, EmailProvider } from './types'

/**
 * Resend, by a webhook (Webhooks › Add endpoint) signed the Svix way:
 * `svix-signature` holds base64 HMAC-SHA256s of `<svix-id>.<svix-timestamp>.<body>`
 * with the `whsec_` secret Resend shows, which the person pastes in Octadash.
 */

const TYPES: Record<string, EmailEventType> = {
  'email.sent': 'sent',
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delayed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
  'email.suppressed': 'suppressed',
  'email.opened': 'opened',
  'email.clicked': 'clicked',
}

/** A webhook older or newer than this is refused, so a captured one cannot be sent again later. */
const TOLERANCE_MS = 5 * 60_000

export function svixMatches(secret: string, headers: Headers, body: string, now: Date): boolean {
  const id = headers.get('svix-id') ?? headers.get('webhook-id') ?? ''
  const timestamp = headers.get('svix-timestamp') ?? headers.get('webhook-timestamp') ?? ''
  const given = headers.get('svix-signature') ?? headers.get('webhook-signature') ?? ''
  if (!secret || !id || !timestamp || !given) return false
  const seconds = Number(timestamp)
  if (!Number.isFinite(seconds) || Math.abs(now.getTime() - seconds * 1000) > TOLERANCE_MS)
    return false
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  if (key.length === 0) return false
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest()
  return given.split(' ').some((part) => {
    const [version, signature] = part.split(',')
    if (version !== 'v1' || !signature) return false
    const sent = Buffer.from(signature, 'base64')
    return sent.length === expected.length && timingSafeEqual(sent, expected)
  })
}

/** The kind of e-mail: the `category` tag, else the first tag that is not an id. */
export function tagOf(tags: unknown): string {
  if (Array.isArray(tags)) {
    // The API takes tags as [{ name, value }].
    const pairs = tags.map((t) => [str(obj(t).name), str(obj(t).value)] as const)
    return pickTag(pairs)
  }
  return pickTag(Object.entries(obj(tags)).map(([k, v]) => [k, str(v)] as const))
}

function pickTag(pairs: readonly (readonly [string, string])[]): string {
  const category = pairs.find(([k]) => k.toLowerCase() === 'category')
  const chosen = category ?? pairs.find(([k]) => !/(^|_)id$/i.test(k) && !/user|email/i.test(k))
  return short(maskPersonal(chosen?.[1] ?? ''), 80)
}

export const resend: EmailProvider = {
  id: 'resend',
  name: 'Resend',
  secretBy: 'provider',
  senderWord: { en: 'domain', 'pt-BR': 'domínio' },
  dkimSelectors: ['resend'],
  guide: {
    url: 'https://resend.com/docs/dashboard/webhooks/introduction',
    steps: [
      {
        en: 'In Resend, open Webhooks › Add endpoint and paste the endpoint URL below.',
        'pt-BR': 'No Resend, abra Webhooks › Add endpoint e cole a URL abaixo.',
      },
      {
        en: 'Tick the email events (sent, delivered, delivery delayed, bounced, complained, failed, suppressed; opened and clicked if you track them) and add it.',
        'pt-BR':
          'Marque os eventos de e-mail (sent, delivered, delivery delayed, bounced, complained, failed, suppressed; opened e clicked se você acompanha) e adicione.',
      },
      {
        en: 'Copy its signing secret (starts with whsec_) and paste it here in "Paste the signing secret".',
        'pt-BR':
          'Copie o signing secret (começa com whsec_) e cole aqui em "Colar o segredo de assinatura".',
      },
      {
        en: 'To see each kind of e-mail apart, send them with a tag named category ("welcome", "password-reset").',
        'pt-BR':
          'Para ver cada tipo de e-mail separado, envie com uma tag chamada category ("welcome", "password-reset").',
      },
    ],
  },

  async verify({ body, headers, received }, secret) {
    return svixMatches(secret, headers, body, received)
  },

  parse({ body, headers, received }): EmailHookResult {
    const event = parseJson(body)
    const type = str(event.type)
    const mapped = TYPES[type]
    if (!mapped) return { kind: 'other', event: type }
    const data = obj(event.data)
    const messageId = str(data.email_id)
    const from = bareAddress(str(data.from))
    const domain = domainOf(from)
    const to = Array.isArray(data.to) ? data.to.map(str).filter(Boolean) : []
    const bounce = obj(data.bounce)
    const diagnostic = Array.isArray(bounce.diagnosticCode) ? str(bounce.diagnosticCode[0]) : ''
    const failed = obj(data.failed)
    const detail =
      mapped === 'bounced'
        ? [str(bounce.message), diagnostic].filter(Boolean).join(' · ')
        : mapped === 'failed'
          ? str(failed.reason) || str(data.reason)
          : mapped === 'suppressed'
            ? str(obj(data.suppressed).message) || str(obj(data.suppressed).type)
            : ''
    const at = when(event.created_at, received)
    const id = headers.get('svix-id') ?? eventKey(body)
    const recipients = to.length > 0 ? to : ['']
    const events: EmailHookEvent[] = recipients.map((recipient) => ({
      key: eventKey('resend', id, recipient),
      messageId,
      type: mapped,
      at,
      sender: { id: domain, name: domain },
      from,
      recipient,
      subject: short(maskPersonal(str(data.subject), [from]), 200),
      tag: tagOf(data.tags),
      bounce:
        mapped === 'bounced'
          ? str(bounce.type).toLowerCase() === 'permanent'
            ? 'hard'
            : 'soft'
          : '',
      detail: short(maskPersonal(detail)),
    }))
    return domain ? { kind: 'events', event: type, events } : { kind: 'other', event: type }
  },
}
