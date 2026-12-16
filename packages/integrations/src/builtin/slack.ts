import { createHmac, timingSafeEqual } from 'node:crypto'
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

const config = z.object({
  /** An incoming webhook of a Slack app: it posts to the channel chosen when it was made. */
  webhookUrl: z.url().regex(/^https:\/\/hooks\.slack\.com\//, 'A Slack incoming webhook URL'),
  /** The app's signing secret. With it, messages carry "I'm on it" and "Resolved". */
  signingSecret: z
    .string()
    .regex(/^[0-9a-z]{20,100}$/i, 'The signing secret from Basic Information')
    .optional(),
})

type SlackConfig = z.infer<typeof config>

const icon: Record<AlertSeverity, string> = {
  info: ':information_source:',
  warning: ':warning:',
  critical: ':red_circle:',
  resolved: ':white_check_mark:',
}

/** Slack's mrkdwn: only these three are special in text. */
function escapeMrkdwn(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** The id each button carries: the action and the message it acts on. */
const ACTIONS_BLOCK = 'octadash-actions'

interface SlackBlock {
  type: string
  block_id?: string
  [key: string]: unknown
}

function buttonsBlock(
  labels: ChatButtonLabels,
  url: string | undefined,
  ref: string | undefined,
  left: ChatAction[],
): SlackBlock | null {
  const elements: Record<string, unknown>[] = []
  if (ref && left.includes('take')) {
    elements.push({
      type: 'button',
      action_id: 'take',
      value: ref,
      style: 'primary',
      text: { type: 'plain_text', text: labels.take },
    })
  }
  if (ref && left.includes('resolve')) {
    elements.push({
      type: 'button',
      action_id: 'resolve',
      value: ref,
      text: { type: 'plain_text', text: labels.resolve },
    })
  }
  if (url) {
    elements.push({
      type: 'button',
      action_id: 'open',
      url,
      text: { type: 'plain_text', text: labels.open },
    })
  }
  return elements.length > 0 ? { type: 'actions', block_id: ACTIONS_BLOCK, elements } : null
}

/** The message as Slack blocks, with the buttons when the channel has them on. */
export function slackMessage(message: AlertMessage, interactive: boolean) {
  const lines = [`${icon[message.severity]} *${escapeMrkdwn(message.title)}*`]
  if (message.project) lines.push(escapeMrkdwn(message.project.name))
  if (message.body) lines.push(escapeMrkdwn(message.body))
  const blocks: SlackBlock[] = [
    { type: 'section', text: { type: 'mrkdwn', text: lines.join('\n').slice(0, 3000) } },
  ]
  if (message.buttons) {
    const ref = interactive ? message.buttons.ref : undefined
    const actions = buttonsBlock(message.buttons, message.url, ref, ['take', 'resolve'])
    if (actions) blocks.push(actions)
  }
  return { text: `${message.title}${message.project ? ` · ${message.project.name}` : ''}`, blocks }
}

async function post(url: string, payload: unknown, fetchFn: typeof fetch, signal?: AbortSignal) {
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Slack answered ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`)
  }
}

export const slack = defineNotification({
  id: 'slack',
  kind: 'notification',
  name: 'Slack',
  description: {
    en: 'Sends alerts to a Slack channel through your own Slack app, with "I\'m on it" and "Resolved" buttons.',
    'pt-BR':
      'Envia alertas para um canal do Slack pelo seu próprio app do Slack, com os botões "Estou cuidando" e "Resolvido".',
  },
  docsUrl: 'https://docs.octadash.com/use/alert-channels#slack',
  config,
  secretKeys: ['webhookUrl', 'signingSecret'],
  async test(cfg, ctx) {
    try {
      await post(cfg.webhookUrl, { text: 'Octadash: test message' }, ctx.fetch, ctx.signal)
      return { ok: true }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  },
  async send(message, cfg, ctx) {
    await post(
      cfg.webhookUrl,
      slackMessage(message, Boolean(cfg.signingSecret)),
      ctx.fetch,
      ctx.signal,
    )
  },
})

/** How old a signed request may be: Slack's own advice is five minutes. */
const SLACK_MAX_AGE_S = 5 * 60

/** Slack's request signature: "v0=" + HMAC SHA-256 of "v0:<timestamp>:<body>". */
export function slackSignature(signingSecret: string, timestamp: string, body: string) {
  return `v0=${createHmac('sha256', signingSecret).update(`v0:${timestamp}:${body}`).digest('hex')}`
}

function sameText(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

interface SlackAction {
  type: 'block_actions'
  user?: { id?: string; name?: string; username?: string }
  team?: { id?: string }
  actions?: { action_id?: string; value?: string }[]
  response_url?: string
  message?: { text?: string; blocks?: SlackBlock[] }
}

function withoutButtons(blocks: SlackBlock[]) {
  return blocks.filter((block) => block.block_id !== ACTIONS_BLOCK)
}

/** The "open" link button of the message, to keep it after the others go. */
function openUrl(blocks: SlackBlock[]): string | undefined {
  const actions = blocks.find((block) => block.block_id === ACTIONS_BLOCK)
  const elements = (actions?.elements as { action_id?: string; url?: string }[] | undefined) ?? []
  return elements.find((element) => element.action_id === 'open')?.url
}

export const slackButtons: ChatButtons<SlackConfig> = {
  enabled: (cfg) => Boolean(cfg.signingSecret),
  read({ headers, body }, cfg, now) {
    const timestamp = headers.get('x-slack-request-timestamp') ?? ''
    const signature = headers.get('x-slack-signature') ?? ''
    if (!cfg.signingSecret || !/^\d+$/.test(timestamp)) return { type: 'invalid' }
    if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > SLACK_MAX_AGE_S) {
      return { type: 'invalid' }
    }
    if (!sameText(signature, slackSignature(cfg.signingSecret, timestamp, body))) {
      return { type: 'invalid' }
    }
    const raw = new URLSearchParams(body).get('payload')
    let payload: SlackAction | null = null
    try {
      payload = raw ? (JSON.parse(raw) as SlackAction) : null
    } catch {
      payload = null
    }
    const action = payload?.actions?.[0]
    const ok = new Response(null, { status: 200 })
    if (payload?.type !== 'block_actions' || !action) return { type: 'answer', response: ok }
    if (action.action_id !== 'take' && action.action_id !== 'resolve') {
      return { type: 'answer', response: ok }
    }
    const userId = payload.user?.id
    if (!userId || !action.value) return { type: 'answer', response: ok }
    return {
      type: 'click',
      action: action.action_id,
      ref: action.value,
      person: {
        id: `${payload.team?.id ?? ''}:${userId}`,
        name: payload.user?.name || payload.user?.username || userId,
      },
      raw: payload,
    } satisfies ChatRequest
  },
  async reply(request, outcome, _cfg, ctx) {
    const payload = request.raw as SlackAction
    const url = payload.response_url
    if (url?.startsWith('https://hooks.slack.com/')) {
      if (outcome.type === 'private') {
        const text = outcome.link
          ? `${escapeMrkdwn(outcome.text)} <${outcome.link.url}|${escapeMrkdwn(outcome.link.label)}>`
          : escapeMrkdwn(outcome.text)
        await post(
          url,
          { response_type: 'ephemeral', replace_original: false, text },
          ctx.fetch,
          ctx.signal,
        )
      } else {
        const blocks = payload.message?.blocks ?? []
        const next = withoutButtons(blocks)
        next.push({
          type: 'context',
          elements: [{ type: 'mrkdwn', text: escapeMrkdwn(outcome.line) }],
        })
        const actions = buttonsBlock(
          outcome.labels,
          openUrl(blocks),
          request.type === 'click' ? request.ref : undefined,
          outcome.left,
        )
        if (actions) next.push(actions)
        await post(
          url,
          { replace_original: true, text: payload.message?.text ?? '', blocks: next },
          ctx.fetch,
          ctx.signal,
        )
      }
    }
    return new Response(null, { status: 200 })
  },
}
