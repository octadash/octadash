import type { LocalizedText, SetupGuide } from '../types'

/**
 * What happened to one e-mail, in the same words for every provider.
 * `sent`: the provider accepted it; `delivered`: the receiving server took
 * it; `delayed`: a temporary failure, the provider keeps trying; `bounced`:
 * the receiving server refused it (`bounce` says if for good); `complained`:
 * the person marked it as spam; `unsubscribed`; `failed`: never left (bad
 * recipient, quota, domain not verified); `suppressed`: not sent because the
 * address bounced or complained before; `opened` and `clicked`.
 */
export type EmailEventType =
  | 'sent'
  | 'delivered'
  | 'delayed'
  | 'bounced'
  | 'complained'
  | 'unsubscribed'
  | 'failed'
  | 'suppressed'
  | 'opened'
  | 'clicked'

export const EMAIL_EVENT_TYPES: readonly EmailEventType[] = [
  'sent',
  'delivered',
  'delayed',
  'bounced',
  'complained',
  'unsubscribed',
  'failed',
  'suppressed',
  'opened',
  'clicked',
]

/**
 * Who sends: a domain (Resend, SES) or a Postmark server and stream. Each
 * gets its product in Octadash, as a repository does for deploys.
 */
export interface EmailSender {
  /** The provider's id for it; never changes. */
  id: string
  name: string
}

/** One event for one recipient. The recipient's address leaves the provider module only to be hashed. */
export interface EmailHookEvent {
  /** Unique per event; a webhook sent again carries the same one. */
  key: string
  /** The provider's id of the e-mail: its events share it. */
  messageId: string
  type: EmailEventType
  at: Date
  sender: EmailSender
  /** The sending address ("no-reply@shop.example"): the product's own, not a person's. */
  from: string
  /** The recipient's address, only for `recipientOf`; never stored. */
  recipient: string
  subject: string
  /** The kind of e-mail ("welcome", "password-reset"), from the provider's tag. */
  tag: string
  /** For a bounce: `hard` (for good), `soft` (temporary) or ''. */
  bounce: 'hard' | 'soft' | ''
  /** What the receiving server or the provider said, for bounces, complaints and failures. */
  detail: string
}

export type EmailHookResult =
  | {
      kind: 'events'
      event: string
      events: EmailHookEvent[]
      /** DKIM selectors seen in the e-mail's own headers (Amazon SES), to check their DNS. */
      dkim?: { domain: string; selector: string }[]
    }
  /** Amazon SNS asks to confirm the subscription: Octadash opens this address once. */
  | { kind: 'confirm'; event: string; url: string; topic: string }
  /** Something that is not about e-mails sent (a contact, a domain, an inbound e-mail). */
  | { kind: 'other'; event: string }

export interface EmailHookInput {
  body: string
  headers: Headers
  received: Date
}

export interface EmailHookDeps {
  fetch: typeof fetch
}

/**
 * A provider that tells Octadash what happened to each e-mail by webhook.
 * Read only: nothing here sends an e-mail or changes the provider.
 */
export interface EmailProvider {
  /** Stored in the database; never renamed. */
  id: 'resend' | 'postmark' | 'ses'
  name: string
  /**
   * How a webhook proves it came from the provider: the provider's signing
   * secret, pasted in the panel (Resend); a password Octadash makes, sent
   * as basic auth (Postmark); or the provider's own certificate (Amazon SNS),
   * with the topic pinned at the first confirmation.
   */
  secretBy: 'provider' | 'octadash' | 'certificate'
  guide: SetupGuide
  /** What a sender is called here: "domain", "server and stream". */
  senderWord: LocalizedText
  /** The DKIM selectors the provider uses for every domain; [] when they differ per domain. */
  dkimSelectors: string[]
  /** True when the webhook came from the provider. `secret` is '' when none is kept yet. */
  verify(input: EmailHookInput, secret: string, deps: EmailHookDeps): Promise<boolean>
  /** Reads a verified webhook. Throws `EmailHookBodyError` on a body that is not the provider's. */
  parse(input: EmailHookInput): EmailHookResult
}
