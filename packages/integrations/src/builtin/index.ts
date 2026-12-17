import type { ChatButtons, Integration } from '../types'
import { discord, discordButtons } from './discord'
import { resend, smtp } from './email'
import { googleChat } from './google-chat'
import { ntfy } from './ntfy'
import { pagerduty } from './pagerduty'
import { pushover } from './pushover'
import { slack, slackButtons } from './slack'
import { teams } from './teams'
import { telegram, telegramButtons } from './telegram'
import { webhook } from './webhook'

/** Integrations shipped with Octadash. */
export const builtinIntegrations: Integration[] = [
  smtp,
  resend,
  telegram,
  slack,
  discord,
  teams,
  googleChat,
  ntfy,
  pushover,
  pagerduty,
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
export { googleChatMessage } from './google-chat'
export { ntfyPayload } from './ntfy'
export { pagerDutyEvents } from './pagerduty'
export { pushoverForm } from './pushover'
export { slackMessage, slackSignature } from './slack'
export { teamsMessage } from './teams'
export {
  deleteTelegramWebhook,
  findTelegramChats,
  setTelegramWebhook,
  type TelegramChat,
  telegramApi,
} from './telegram'
export {
  discord,
  googleChat,
  ntfy,
  pagerduty,
  pushover,
  resend,
  slack,
  smtp,
  teams,
  telegram,
  webhook,
}
