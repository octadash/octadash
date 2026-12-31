import type { z } from 'zod'

/** Text shown in the panel, in every language the UI supports. */
export interface LocalizedText {
  en: string
  'pt-BR': string
}

/**
 * Where something is made in a provider's own dashboard, and how: a direct
 * link and a few short steps, shown beside the field so nobody has to find
 * the page on their own.
 */
export interface SetupGuide {
  url: string
  steps: LocalizedText[]
}

/**
 * What an integration does:
 * - `notification`: a channel that receives alerts (email, Telegram, Slack, webhook...).
 * - `source`: a service Octadash reads data from (Stripe, Asaas, AbacatePay, Paddle, OpenAI...).
 */
export type IntegrationKind = 'notification' | 'source'

export interface TestResult {
  ok: boolean
  message?: string
}

export interface IntegrationContext {
  /** fetch is injected so integrations are easy to test and can be proxied. */
  fetch: typeof fetch
  signal?: AbortSignal
}

/**
 * The contract every integration implements. Users pick integrations in the
 * panel, fill the form generated from `config`, press "Test" and save. Nothing is
 * chosen at install time, in the spirit of Coolify's notification settings.
 */
export interface IntegrationBase<TConfig extends z.ZodType = z.ZodType> {
  /** Stable id, kebab-case, never renamed once released (stored in the database). */
  id: string
  kind: IntegrationKind
  name: string
  description: LocalizedText
  docsUrl?: string
  /** Validates and documents the settings form. Rendered with z.toJSONSchema(). */
  config: TConfig
  /** Config keys stored encrypted and never sent back to the browser. */
  secretKeys: readonly string[]
  test(config: z.infer<TConfig>, ctx: IntegrationContext): Promise<TestResult>
}

export type AlertSeverity = 'info' | 'warning' | 'critical' | 'resolved'

export interface AlertMessage {
  /** An alert (the default) or the daily summary. */
  type?: 'alert' | 'summary'
  severity: AlertSeverity
  title: string
  body: string
  /** Product (project) the alert belongs to, when there is one. */
  project?: { id: string; name: string }
  /** Link back to the panel. */
  url?: string
  occurredAt: Date
  /**
   * Buttons a chat may draw under the message, with their words already in
   * the channel's language. `ref` is set only when the message can be acted
   * on (an emergency that opened): "I'm on it" and "Resolved" then send it
   * back, and Octadash finds the emergencies the message was about.
   */
  buttons?: ChatButtonLabels & { ref?: string }
  /**
   * "I'm on it" from an e-mail written to one person: a signed link to the
   * panel that takes the emergencies as them. E-mails show it as a line; the
   * other integrations leave it out.
   */
  take?: { label: string; url: string }
  /**
   * Each emergency the message is about, with a key that stays the same from
   * the message that opens it to the one that resolves it, for tools that
   * track each one (PagerDuty).
   */
  items?: AlertItem[]
}

export interface AlertItem {
  /** Stable for the emergency's whole life: its id. */
  key: string
  title: string
  product?: string
}

export interface ChatButtonLabels {
  take: string
  resolve: string
  open: string
}

export interface NotificationIntegration<TConfig extends z.ZodType = z.ZodType>
  extends IntegrationBase<TConfig> {
  kind: 'notification'
  /**
   * Sends the message. A chat whose messages can be edited later answers with
   * its own id for the message when it carried buttons (`buttons.ref`), so
   * the message can follow the emergency (see `ChatButtons.edit`).
   */
  send(
    message: AlertMessage,
    config: z.infer<TConfig>,
    ctx: IntegrationContext,
  ): Promise<string | undefined | void>
}

/** Sources are defined per module (revenue, AI cost, infra cost). Their methods arrive with those modules. */
export interface SourceIntegration<TConfig extends z.ZodType = z.ZodType>
  extends IntegrationBase<TConfig> {
  kind: 'source'
  /** Modules this source feeds, e.g. ['revenue'] for Stripe. */
  feeds: readonly string[]
}

export type Integration = NotificationIntegration | SourceIntegration

/** What a person did with a button in a chat. */
export type ChatAction = 'take' | 'resolve'

/** The chat person who pressed a button, as the chat knows them. */
export interface ChatPerson {
  /** Stable id in that chat (a Slack id carries its workspace: "T1:U1"). */
  id: string
  name: string
}

/** A request a chat sent to Octadash, once its signature was checked. */
export type ChatRequest =
  /** Not from the chat: the signature or the secret did not match. */
  | { type: 'invalid' }
  /** Nothing to do (a ping, another kind of update): answer with this. */
  | { type: 'answer'; response: Response }
  /** A button: act on the message `ref` names, then answer with `reply`. */
  | { type: 'click'; action: ChatAction; ref: string; person: ChatPerson; raw: unknown }
  /** Telegram: the person opened the bot in private to link their account. */
  | { type: 'start'; person: ChatPerson; raw: unknown }

/** What Octadash answers to a click or a start. */
export type ChatOutcome =
  /** Done: `line` is added to the message, and only the buttons in `left` stay. */
  | { type: 'done'; line: string; left: ChatAction[]; labels: ChatButtonLabels }
  /** Seen only by the person who pressed: a short text and maybe a link. */
  | { type: 'private'; text: string; link?: { url: string; label: string } }

/**
 * A notification integration whose messages carry buttons. The panel serves
 * one address per channel; the chat calls it when someone presses a button.
 */
export interface ChatButtons<TConfig = Record<string, unknown>> {
  /** Whether this channel's settings turn the buttons on. */
  enabled(config: TConfig): boolean
  /** Checks the request came from the chat and reads it. */
  read(
    request: { headers: Headers; body: string; secret: string },
    config: TConfig,
    now: Date,
  ): ChatRequest
  /** Answers the chat: updates the message, or tells only the person. */
  reply(
    request: Extract<ChatRequest, { type: 'click' | 'start' }>,
    outcome: ChatOutcome,
    config: TConfig,
    ctx: IntegrationContext,
  ): Promise<Response>
  /**
   * Brings a message sent earlier up to date when its emergency changed
   * anywhere else (the panel, an AI app, the API, another chat): `sent` is
   * what `send` answered, `message` the message as it was sent. Absent when
   * the chat cannot edit what it sent (Slack's incoming webhooks).
   */
  edit?(
    sent: string,
    message: AlertMessage,
    state: ChatEdit,
    config: TConfig,
    ctx: IntegrationContext,
  ): Promise<void>
}

/** What a message shows once its emergency changed: one line, and the buttons still useful. */
export interface ChatEdit {
  line: string
  left: ChatAction[]
}
