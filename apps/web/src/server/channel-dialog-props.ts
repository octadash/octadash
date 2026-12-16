import {
  builtinIntegrations,
  formFields,
  type NotificationIntegration,
} from '@octadash/integrations'
import {
  BellRingIcon,
  HashIcon,
  MailIcon,
  MessagesSquareIcon,
  SendIcon,
  WebhookIcon,
} from 'lucide-react'
import { getLocale, getTranslations } from 'next-intl/server'
import type { ChannelDialogLabels, ChannelType, Kind } from '@/components/channel-dialog'

const notifiers = builtinIntegrations.filter(
  (i): i is NotificationIntegration => i.kind === 'notification',
)

export const CHANNEL_KIND: Record<string, Exclude<Kind, 'whatsapp'>> = {
  smtp: 'email',
  resend: 'email',
  telegram: 'telegram',
  slack: 'slack',
  discord: 'discord',
  ntfy: 'ntfy',
  webhook: 'webhook',
}

export const CHANNEL_ICON = {
  email: MailIcon,
  telegram: SendIcon,
  slack: HashIcon,
  discord: MessagesSquareIcon,
  ntfy: BellRingIcon,
  webhook: WebhookIcon,
}

/**
 * What the channel dialog needs, translated: the types to pick from, its
 * words, and a one-line "where it sends" for the lists. Shared by the team's
 * Channels and each person's own channels in Notifications. `only` narrows
 * the types (a person's own channels have no e-mail: their address is used).
 */
export async function channelDialogProps(only?: (id: string) => boolean) {
  const [t, locale] = await Promise.all([getTranslations('channels'), getLocale()])
  const uiLocale = locale === 'pt-BR' ? 'pt-BR' : 'en'
  const types: ChannelType[] = notifiers
    .filter((i) => !only || only(i.id))
    .map((integration) => ({
      id: integration.id,
      name: integration.name,
      description: integration.description[uiLocale],
      docsUrl: integration.docsUrl,
      fields: formFields(integration).map((field) => {
        const base = `fields.${integration.id}.${field.key}`
        const has = (key: string) => t.has(key as never)
        return {
          ...field,
          label: t(base as never),
          hint: has(`${base}Hint`) ? t(`${base}Hint` as never) : undefined,
          placeholder: has(`${base}Placeholder`) ? t(`${base}Placeholder` as never) : undefined,
          info: has(`${base}Info`)
            ? {
                title: t(`${base}InfoTitle` as never),
                body: t(`${base}Info` as never),
                label: t('about', { field: t(base as never) }),
              }
            : undefined,
        }
      }),
    }))

  const labels = (editing: boolean): ChannelDialogLabels => ({
    title: editing ? t('editTitle') : t('addTitle'),
    intro: t('dialogIntro'),
    type: t('type'),
    kinds: {
      email: t('kinds.email'),
      telegram: t('kinds.telegram'),
      slack: t('kinds.slack'),
      discord: t('kinds.discord'),
      ntfy: t('kinds.ntfy'),
      webhook: t('kinds.webhook'),
      whatsapp: t('kinds.whatsapp'),
    },
    later: t('later'),
    sendThrough: t('sendThrough'),
    name: t('name'),
    namePlaceholder: {
      email: t('namePlaceholders.email'),
      telegram: t('namePlaceholders.telegram'),
      slack: t('namePlaceholders.slack'),
      discord: t('namePlaceholders.discord'),
      ntfy: t('namePlaceholders.ntfy'),
      webhook: t('namePlaceholders.webhook'),
    },
    locale: t('locale'),
    locales: [
      { value: 'en', label: 'English' },
      { value: 'pt-BR', label: 'Português' },
    ],
    secretSaved: t('secretSaved'),
    docs: t('docs'),
    cancel: t('cancel'),
    test: t('sendTest'),
    submit: editing ? t('save') : t('add'),
    find: {
      trigger: t('find.trigger'),
      searching: t('find.searching'),
      pick: t('find.pick'),
      topic: t('find.topic'),
      kinds: {
        private: t('find.kinds.private'),
        group: t('find.kinds.group'),
        channel: t('find.kinds.channel'),
      },
    },
  })

  /** Where a channel sends, in a line: addresses, chat or URL. */
  const target = (integration: string, config: Record<string, unknown>) => {
    switch (integration) {
      case 'smtp':
        return t('target.smtp', { to: String(config.to ?? ''), host: String(config.host ?? '') })
      case 'resend':
        return t('target.resend', { to: String(config.to ?? '') })
      case 'telegram':
        return config.threadId
          ? t('target.telegramTopic', {
              chat: String(config.chatId ?? ''),
              topic: String(config.threadId),
            })
          : t('target.telegram', { chat: String(config.chatId ?? '') })
      case 'slack':
        return t('target.slack')
      case 'discord':
        return config.channelId
          ? t('target.discord', { channel: String(config.channelId) })
          : t('target.discordWebhook')
      case 'ntfy':
        return t('target.ntfy', {
          topic: String(config.topic ?? ''),
          server: String(config.server ?? 'https://ntfy.sh').replace(/^https?:\/\//, ''),
        })
      default:
        return String(config.url ?? '')
    }
  }

  return { types, labels, target, uiLocale }
}
