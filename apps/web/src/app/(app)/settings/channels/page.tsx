import { lastNotifications, listChannels, listRules } from '@octadash/db'
import {
  CircleCheckIcon,
  MessageCircleIcon,
  PlusIcon,
  SendIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import { getFormatter, getTranslations } from 'next-intl/server'
import { ChannelDialog } from '@/components/channel-dialog'
import { CopyField } from '@/components/copy-field'
import { DeleteChannelDialog } from '@/components/delete-channel-dialog'
import { InfoTip } from '@/components/info-tip'
import { SettingsHeader } from '@/components/settings-page'
import { TestChannelButton } from '@/components/test-channel-button'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { CHANNEL_ICON, CHANNEL_KIND, channelDialogProps } from '@/server/channel-dialog-props'
import { buttonsAddress, hasButtons } from '@/server/chat-actions'
import { services } from '@/server/context'
import { inviteChannelOf } from '@/server/invitations'
import { canManage, requireWholeOrg } from '@/server/session'

/** Settings › Channels: where emergencies go, with each channel's last result. */
export default async function ChannelsPage() {
  const { org } = await requireWholeOrg()
  const { db, env } = services()
  const [channels, last, rules, t, format, { types, labels, target, uiLocale }] = await Promise.all(
    [
      listChannels(db, org.id),
      lastNotifications(db, org.id),
      listRules(db, org.id, null),
      getTranslations('channels'),
      getFormatter(),
      channelDialogProps(),
    ],
  )
  const manager = canManage(org.role)
  const sending = rules.filter((rule) => rule.level === 'emergency').length

  const addButton = (
    <ChannelDialog
      trigger={
        <Button>
          <PlusIcon />
          {t('add')}
        </Button>
      }
      types={types}
      values={{ integration: 'smtp', name: '', locale: uiLocale, config: {}, savedSecrets: [] }}
      labels={labels(false)}
    />
  )

  const mailer = inviteChannelOf(channels)
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader
        title={t('title')}
        intro={t('intro')}
        action={manager && channels.length > 0 ? addButton : undefined}
      />

      {channels.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SendIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
          {manager && <EmptyContent>{addButton}</EmptyContent>}
        </Empty>
      ) : (
        <section
          aria-labelledby="channels-count"
          className="flex flex-col rounded-xl border border-border bg-card"
        >
          <h2
            id="channels-count"
            className="flex items-center gap-1 border-b border-border px-4 py-3 text-sm"
          >
            <span className="font-semibold">{t('count', { count: channels.length })}</span>
            <span className="text-muted-foreground">· {t('usedBy', { count: sending })}</span>
            <InfoTip label={t('rulesInfoLabel')} title={t('rulesInfoTitle')}>
              {t('rulesInfo')}
            </InfoTip>
          </h2>
          <ul className="divide-y divide-border">
            {channels.map((channel) => {
              const sent = last.get(channel.id)
              const kind = CHANNEL_KIND[channel.integration] ?? 'webhook'
              const Icon = CHANNEL_ICON[kind]
              const config = (channel.config as Record<string, unknown>) ?? {}
              const signed = Boolean((channel.secrets as Record<string, string>)?.secret)
              const buttons = hasButtons(
                channel.integration,
                config,
                Object.keys((channel.secrets as object) ?? {}),
              )
              return (
                <li key={channel.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                  <span className="mt-0.5 flex size-8 items-center justify-center rounded-lg bg-secondary">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{channel.name}</span>
                      <Badge variant="secondary">{t(`kinds.${kind}`)}</Badge>
                      <Badge variant="outline">
                        {channel.locale === 'pt-BR' ? 'Português' : 'English'}
                      </Badge>
                      {channel.id === mailer?.id && (
                        <Badge variant="outline">{t('sendsInvites')}</Badge>
                      )}
                      {buttons && <Badge variant="outline">{t('buttons.on')}</Badge>}
                    </p>
                    <p className="truncate text-sm text-muted-foreground">
                      {target(channel.integration, config)}
                      {kind === 'webhook' && signed && ` · ${t('signed')}`}
                    </p>
                    {buttons && manager && channel.integration !== 'telegram' && (
                      <div className="mt-1 flex flex-col gap-1">
                        <span className="text-xs font-medium">{t('buttons.address')}</span>
                        <CopyField
                          value={buttonsAddress(env.OCTADASH_URL, channel.integration, channel.id)}
                          label={t('buttons.address')}
                          copyLabel={t('buttons.copy')}
                          copiedLabel={t('buttons.copied')}
                        />
                        <span className="text-xs text-muted-foreground">
                          {channel.integration === 'slack'
                            ? t('buttons.slackHint')
                            : t('buttons.discordHint')}
                        </span>
                      </div>
                    )}
                    {sent ? (
                      <p className="flex items-center gap-1.5 text-xs">
                        {sent.ok ? (
                          <CircleCheckIcon className="size-3.5 text-ok" aria-hidden />
                        ) : (
                          <TriangleAlertIcon className="size-3.5 text-error" aria-hidden />
                        )}
                        <span className={sent.ok ? 'text-muted-foreground' : 'text-error'}>
                          {sent.ok
                            ? t('lastOk', { when: format.relativeTime(sent.sent_at) })
                            : t('lastFailed', {
                                when: format.relativeTime(sent.sent_at),
                                error: sent.error ?? '',
                              })}
                        </span>
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t('neverSent')}</p>
                    )}
                  </div>
                  {manager && (
                    <div className="flex flex-wrap items-center gap-1">
                      <TestChannelButton
                        channelId={channel.id}
                        labels={{ trigger: t('sendTest'), sending: t('testing'), ok: t('testOk') }}
                      />
                      <ChannelDialog
                        trigger={
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={t('editLabel', { name: channel.name })}
                          >
                            {t('edit')}
                          </Button>
                        }
                        types={types}
                        values={{
                          id: channel.id,
                          integration: channel.integration,
                          name: channel.name,
                          locale: channel.locale,
                          config,
                          savedSecrets: Object.keys((channel.secrets as object) ?? {}),
                        }}
                        labels={labels(true)}
                      />
                      <DeleteChannelDialog
                        channelId={channel.id}
                        labels={{
                          trigger: t('delete'),
                          title: t('deleteTitle', { name: channel.name }),
                          body: t('deleteBody'),
                          cancel: t('cancel'),
                        }}
                      />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <section
        aria-labelledby="whatsapp-title"
        className="flex flex-col gap-1 rounded-xl border border-dashed border-border p-4 text-sm"
      >
        <h2 id="whatsapp-title" className="flex items-center gap-2 font-medium">
          <MessageCircleIcon className="size-4" aria-hidden />
          WhatsApp
          <Badge variant="secondary">{t('later')}</Badge>
        </h2>
        <p className="text-muted-foreground">{t('whatsapp')}</p>
      </section>
    </div>
  )
}
