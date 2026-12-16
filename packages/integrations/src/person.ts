import { builtinIntegrations } from './builtin'
import { emailSubject, emailText, isEmailIntegration, sendDirectEmail } from './builtin/email'
import type { AlertMessage, NotificationIntegration } from './types'

/**
 * Reaching one person: their account's e-mail, through the organization's
 * e-mail channel, and their own channels. The rows come from the database
 * already decrypted by the caller (the panel or the worker), so this package
 * stays free of storage.
 */

/** A channel's integration and its settings, secrets decrypted. */
export interface ChannelSettings {
  id: string
  integration: string
  config: Record<string, unknown>
}

export interface PersonToReach {
  userId: string
  /** Their account's address, when e-mail was chosen. */
  email: string | null
  channels: ChannelSettings[]
}

/** One attempt: to whom, through which channel (null: the personal e-mail), and how it went. */
export interface PersonDelivery {
  userId: string
  channelId: string | null
  ok: boolean
  error: string | null
  /** The id the message was sent under, when its buttons name it. */
  id?: string
  /** The chat's own id for the message, when it can be edited later. */
  sent?: string
}

const notifiers = new Map(
  builtinIntegrations
    .filter((i): i is NotificationIntegration => i.kind === 'notification')
    .map((i) => [i.id, i]),
)

/**
 * Sends one message to each person, by e-mail and on each of their channels,
 * in parallel. A failure on one destination never stops the others; every
 * attempt comes back, to be recorded.
 */
export async function reachPeople(
  people: PersonToReach[],
  message: AlertMessage,
  options: {
    emailChannel: ChannelSettings | null
    fetch: typeof fetch
    timeoutMs: number
    /**
     * Gives each chat message its own id, which its "I'm on it" and
     * "Resolved" buttons carry. Left out when the message cannot be acted on.
     */
    newId?: () => string
  },
): Promise<PersonDelivery[]> {
  const attempts: Promise<PersonDelivery>[] = []
  const attempt = (
    userId: string,
    channelId: string | null,
    run: () => Promise<string | undefined | void>,
    id?: string,
  ) =>
    run().then(
      (sent): PersonDelivery => ({
        userId,
        channelId,
        ok: true,
        error: null,
        ...(id ? { id } : {}),
        ...(sent ? { sent } : {}),
      }),
      (err: unknown): PersonDelivery => ({
        userId,
        channelId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        ...(id ? { id } : {}),
      }),
    )
  for (const person of people) {
    if (person.email) {
      const mailer = options.emailChannel
      const to = person.email
      attempts.push(
        attempt(person.userId, null, async () => {
          if (!mailer || !isEmailIntegration(mailer.integration)) {
            throw new Error('no e-mail channel in the organization')
          }
          await sendDirectEmail(
            mailer.integration,
            mailer.config,
            { to, subject: emailSubject(message), text: emailText(message) },
            { fetch: options.fetch, signal: AbortSignal.timeout(options.timeoutMs) },
          )
        }),
      )
    }
    for (const channel of person.channels) {
      const id = message.buttons && options.newId ? options.newId() : undefined
      const own =
        id && message.buttons ? { ...message, buttons: { ...message.buttons, ref: id } } : message
      attempts.push(
        attempt(
          person.userId,
          channel.id,
          async () => {
            const integration = notifiers.get(channel.integration)
            if (!integration) throw new Error(`unknown integration ${channel.integration}`)
            return integration.send(own, integration.config.parse(channel.config), {
              fetch: options.fetch,
              signal: AbortSignal.timeout(options.timeoutMs),
            })
          },
          id,
        ),
      )
    }
  }
  return Promise.all(attempts)
}
