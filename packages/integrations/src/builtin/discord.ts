import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import { defineNotification } from '../define'
import type {
  AlertMessage,
  AlertSeverity,
  ChatAction,
  ChatButtonLabels,
  ChatButtons,
  ChatRequest,
} from '../types'

/**
 * Two ways to send: a channel webhook (the quickest: a URL, no app), or a bot
 * of your own Discord app, which is the only way Discord lets a message carry
 * buttons that call back.
 */
const config = z
  .object({
    webhookUrl: z
      .url()
      .regex(
        /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\//,
        'A Discord channel webhook URL',
      )
      .optional(),
    botToken: z.string().min(50).optional(),
    channelId: z
      .string()
      .regex(/^\d{15,22}$/, 'The channel ID (Developer Mode › Copy Channel ID)')
      .optional(),
    /** The app's public key, from General Information. With the bot, messages carry buttons. */
    publicKey: z
      .string()
      .regex(/^[0-9a-f]{64}$/i, 'The public key from General Information')
      .optional(),
  })
  .refine((cfg) => Boolean(cfg.webhookUrl) || Boolean(cfg.botToken && cfg.channelId), {
    message: 'A webhook URL, or a bot token and a channel ID',
    path: ['webhookUrl'],
  })

type DiscordConfig = z.infer<typeof config>

const API = 'https://discord.com/api/v10'

const color: Record<AlertSeverity, number> = {
  info: 0x3b82f6,
  warning: 0xf5a524,
  critical: 0xe5484d,
  resolved: 0x30a46c,
}

const icon: Record<AlertSeverity, string> = {
  info: 'ℹ️',
  warning: '⚠️',
  critical: '🔴',
  resolved: '✅',
}

interface DiscordComponent {
  type: number
  style?: number
  label?: string
  custom_id?: string
  url?: string
  components?: DiscordComponent[]
}

/** Discord button styles: 1 primary, 3 success, 5 link. */
function buttonRow(
  labels: ChatButtonLabels,
  url: string | undefined,
  ref: string | undefined,
  left: ChatAction[],
): DiscordComponent[] {
  const buttons: DiscordComponent[] = []
  if (ref && left.includes('take')) {
    buttons.push({ type: 2, style: 1, label: labels.take, custom_id: `take:${ref}` })
  }
  if (ref && left.includes('resolve')) {
    buttons.push({ type: 2, style: 3, label: labels.resolve, custom_id: `resolve:${ref}` })
  }
  if (url) buttons.push({ type: 2, style: 5, label: labels.open, url })
  return buttons.length > 0 ? [{ type: 1, components: buttons }] : []
}

/** The message as a Discord embed, with buttons when the bot can receive them. */
export function discordMessage(
  message: AlertMessage,
  interactive: boolean,
  left: ChatAction[] = ['take', 'resolve'],
) {
  const embed: Record<string, unknown> = {
    title: `${icon[message.severity]} ${message.title}`.slice(0, 256),
    description: message.body.slice(0, 4000),
    color: color[message.severity],
    timestamp: message.occurredAt.toISOString(),
  }
  if (message.url) embed.url = message.url
  if (message.project) embed.footer = { text: message.project.name.slice(0, 2048) }
  const components =
    message.buttons && interactive
      ? buttonRow(message.buttons, message.url, message.buttons.ref, left)
      : []
  return { embeds: [embed], components, allowed_mentions: { parse: [] } }
}

async function call(
  cfg: DiscordConfig,
  payload: Record<string, unknown>,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
) {
  const bot = Boolean(cfg.botToken && cfg.channelId)
  const url = bot ? `${API}/channels/${cfg.channelId}/messages` : String(cfg.webhookUrl)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (bot) headers.authorization = `Bot ${cfg.botToken}`
  // A plain webhook cannot carry buttons that call back; only links would show.
  const body = bot ? payload : { ...payload, components: undefined }
  const response = await fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { message?: string } | null
    throw new Error(detail?.message ?? `Discord answered ${response.status}`)
  }
  return bot ? ((await response.json().catch(() => null)) as { id?: string } | null) : null
}

const interactive = (cfg: DiscordConfig) => Boolean(cfg.botToken && cfg.channelId && cfg.publicKey)

export const discord = defineNotification({
  id: 'discord',
  kind: 'notification',
  name: 'Discord',
  description: {
    en: 'Sends alerts to a Discord channel, through a channel webhook or your own bot (the bot adds "I\'m on it" and "Resolved" buttons).',
    'pt-BR':
      'Envia alertas para um canal do Discord, por um webhook do canal ou pelo seu próprio bot (o bot acrescenta os botões "Estou cuidando" e "Resolvido").',
  },
  docsUrl: 'https://docs.octadash.com/use/alert-channels#discord',
  config,
  secretKeys: ['webhookUrl', 'botToken'],
  async test(cfg, ctx) {
    try {
      await call(
        cfg,
        { content: 'Octadash: test message', allowed_mentions: { parse: [] } },
        ctx.fetch,
        ctx.signal,
      )
      return { ok: true }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  },
  async send(message, cfg, ctx) {
    const sent = await call(cfg, discordMessage(message, interactive(cfg)), ctx.fetch, ctx.signal)
    // A bot's message with buttons can follow its emergency: remember its id.
    if (interactive(cfg) && message.buttons?.ref && sent?.id) return sent.id
  },
})

/** Ed25519 public keys as Node reads them: the 32 raw bytes after a fixed SPKI header. */
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex')

export function verifyDiscord(
  publicKey: string,
  signature: string,
  timestamp: string,
  body: string,
) {
  if (!/^[0-9a-f]{128}$/i.test(signature) || !/^[0-9a-f]{64}$/i.test(publicKey)) return false
  try {
    const key = createPublicKey({
      key: Buffer.concat([SPKI_ED25519, Buffer.from(publicKey, 'hex')]),
      format: 'der',
      type: 'spki',
    })
    return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signature, 'hex'))
  } catch {
    return false
  }
}

interface DiscordUser {
  id?: string
  username?: string
  global_name?: string | null
}

interface DiscordInteraction {
  type: number
  data?: { custom_id?: string }
  member?: { user?: DiscordUser; nick?: string | null }
  user?: DiscordUser
  message?: { content?: string; embeds?: unknown[]; components?: DiscordComponent[] }
}

/** The link button of the message, to keep it after the others go. */
function openUrl(components: DiscordComponent[] | undefined): string | undefined {
  for (const row of components ?? []) {
    for (const button of row.components ?? []) if (button.url) return button.url
  }
  return undefined
}

/** Discord interaction types: 1 ping, 3 a button. Answers: 1 pong, 4 a message, 7 update it. */
export const discordButtons: ChatButtons<DiscordConfig> = {
  enabled: interactive,
  read({ headers, body }, cfg) {
    const signature = headers.get('x-signature-ed25519') ?? ''
    const timestamp = headers.get('x-signature-timestamp') ?? ''
    if (!cfg.publicKey || !verifyDiscord(cfg.publicKey, signature, timestamp, body)) {
      return { type: 'invalid' }
    }
    let interaction: DiscordInteraction | null = null
    try {
      interaction = JSON.parse(body) as DiscordInteraction
    } catch {
      interaction = null
    }
    if (interaction?.type === 1) return { type: 'answer', response: Response.json({ type: 1 }) }
    const [action, ref] = (interaction?.data?.custom_id ?? '').split(':')
    const user = interaction?.member?.user ?? interaction?.user
    if (
      interaction?.type !== 3 ||
      (action !== 'take' && action !== 'resolve') ||
      !ref ||
      !user?.id
    ) {
      // Something Octadash never sent: answer with a quiet update that changes nothing.
      return { type: 'answer', response: Response.json({ type: 6 }) }
    }
    return {
      type: 'click',
      action,
      ref,
      person: {
        id: user.id,
        name: interaction.member?.nick || user.global_name || user.username || user.id,
      },
      raw: interaction,
    } satisfies ChatRequest
  },
  async reply(request, outcome) {
    const interaction = request.raw as DiscordInteraction
    if (outcome.type === 'private') {
      return Response.json({
        type: 4,
        data: {
          content: outcome.text,
          flags: 64,
          components: outcome.link
            ? [
                {
                  type: 1,
                  components: [
                    { type: 2, style: 5, label: outcome.link.label, url: outcome.link.url },
                  ],
                },
              ]
            : [],
        },
      })
    }
    const content = [interaction.message?.content, outcome.line].filter(Boolean).join('\n')
    return Response.json({
      type: 7,
      data: {
        content: content.slice(0, 2000),
        embeds: interaction.message?.embeds ?? [],
        components: buttonRow(
          outcome.labels,
          openUrl(interaction.message?.components),
          request.type === 'click' ? request.ref : undefined,
          outcome.left,
        ),
        allowed_mentions: { parse: [] },
      },
    })
  },
  async edit(sent, message, state, cfg, ctx) {
    if (!cfg.botToken || !cfg.channelId) return
    const response = await ctx.fetch(`${API}/channels/${cfg.channelId}/messages/${sent}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bot ${cfg.botToken}` },
      body: JSON.stringify({
        ...discordMessage(message, true, state.left),
        content: state.line.slice(0, 2000),
      }),
      signal: ctx.signal,
    })
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as { message?: string } | null
      throw Object.assign(new Error(detail?.message ?? `Discord answered ${response.status}`), {
        status: response.status,
      })
    }
  },
}
