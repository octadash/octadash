import type { ChatButtons, Integration } from '../types'
import { discord, discordButtons } from './discord'
import { resend, smtp } from './email'
import { ntfy } from './ntfy'
import { slack, slackButtons } from './slack'
import { telegram, telegramButtons } from './telegram'
import { webhook } from './webhook'

/** Integrations shipped with Octadash. */
export const builtinIntegrations: Integration[] = [
  smtp,
  resend,
  telegram,
  slack,
  discord,
  ntfy,
  webhook,
] as Integration[]

/** The channels whose messages carry "I'm on it" and "Resolved", by integration id. */
export const chatButtons: Record<string, ChatButtons<never>> = {
  slack: slackButtons as ChatButtons<never>,
  discord: discordButtons as ChatButtons<never>,
  telegram: telegramButtons as ChatButtons<never>,
}

export { discordMessage, verifyDiscord } from './discord'
export {
  EMAIL_INTEGRATIONS,
  type EmailIntegration,
  emailSubject,
  emailText,
  isEmailIntegration,
  sendDirectEmail,
} from './email'
export { ntfyPayload } from './ntfy'
export { slackMessage, slackSignature } from './slack'
export {
  deleteTelegramWebhook,
  findTelegramChats,
  setTelegramWebhook,
  type TelegramChat,
  telegramApi,
} from './telegram'
export { discord, ntfy, resend, slack, smtp, telegram, webhook }
