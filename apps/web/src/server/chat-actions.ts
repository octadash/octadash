import { createHmac, timingSafeEqual } from 'node:crypto'
import { closeIncident, type Db, openIncidentIds, takeIncidents } from '@octadash/db'
import type { ChatAction } from '@octadash/integrations'

/** The chats whose messages carry buttons, as people know them. */
export const CHAT_NAMES: Record<string, string> = {
  slack: 'Slack',
  discord: 'Discord',
  telegram: 'Telegram',
}

/**
 * Whether a saved channel's messages carry "I'm on it" and "Resolved", from
 * what it stores: Slack's signing secret, Discord's bot with its public key,
 * Telegram's switch.
 */
export function hasButtons(
  integration: string,
  config: Record<string, unknown>,
  secrets: string[],
) {
  if (integration === 'slack') return secrets.includes('signingSecret')
  if (integration === 'discord') return secrets.includes('botToken') && Boolean(config.publicKey)
  if (integration === 'telegram') return config.buttons === true
  return false
}

/** The address a chat calls when a button is pressed: one per channel. */
export function buttonsAddress(panelUrl: string, integration: string, channelId: string) {
  return `${panelUrl.replace(/\/+$/, '')}/api/chat/${integration}/${channelId}`
}

/**
 * The secret Telegram sends back on every update of a channel's bot. Derived
 * from the install's secret, so nothing new is stored and each channel's is
 * different.
 */
export function telegramSecret(secret: string, channelId: string) {
  return createHmac('sha256', secret).update(`telegram-buttons:${channelId}`).digest('hex')
}

/**
 * Who may press "I'm on it" and "Resolved": owners, admins and members, not a
 * viewer, who only reads. The same rule as the panel's `canOperate`.
 */
export function canActOnEmergencies(role: string) {
  return role.split(',').some((r) => ['owner', 'admin', 'member'].includes(r.trim()))
}

/**
 * The same action as the panel's buttons, by a member: take the emergencies,
 * or close them by hand with a note that says where. Returns how many open
 * emergencies it reached, and how many it left because they are of products
 * the member does not see.
 */
export async function actOnEmergencies(
  db: Db,
  input: {
    orgId: string
    userId: string
    action: ChatAction
    incidentIds: string[]
    /** "Slack": shown on the emergency's record. */
    via: string
    /** The note a close leaves, in the channel's language. */
    closeNote: string
    /** The products the member sees (`null`: all); the others are left alone. */
    access: string[] | null
    at: Date
  },
) {
  const all = await openIncidentIds(db, input.orgId, input.incidentIds)
  const open = input.access ? await openIncidentIds(db, input.orgId, all, input.access) : all
  const outside = all.length - open.length
  if (open.length === 0) return { reached: 0, outside }
  if (input.action === 'take') {
    await takeIncidents(db, input.orgId, open, input.userId, input.at, input.via)
  } else {
    for (const id of open) {
      await closeIncident(db, input.orgId, id, input.userId, input.closeNote, input.at)
    }
  }
  return { reached: open.length, outside }
}

/** What a link to the panel carries: the chat person, and the press to do once linked. */
export interface LinkClaim {
  org: string
  channel: string
  integration: string
  person: string
  name: string
  action?: ChatAction
  ref?: string
  /** Until when it works, in milliseconds. */
  until: number
}

/** A link works for half an hour: long enough to sign in, short enough not to linger in a chat. */
export const LINK_TTL_MS = 30 * 60_000

function mac(secret: string, payload: string) {
  return createHmac('sha256', secret).update(`chat-link:${payload}`).digest('base64url')
}

export function signLink(secret: string, claim: LinkClaim) {
  const payload = Buffer.from(JSON.stringify(claim)).toString('base64url')
  return `${payload}.${mac(secret, payload)}`
}

/** The claim of a link, or null when it was changed or is too old. */
export function readLink(secret: string, token: string, now: Date): LinkClaim | null {
  const [payload, signature] = token.split('.')
  if (!payload || !signature) return null
  const expected = Buffer.from(mac(secret, payload))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  try {
    const claim = JSON.parse(Buffer.from(payload, 'base64url').toString()) as LinkClaim
    if (typeof claim.until !== 'number' || claim.until < now.getTime()) return null
    return claim
  } catch {
    return null
  }
}
