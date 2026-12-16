import {
  EMAIL,
  findEmailChannel,
  getPersonSettings,
  lastNotifications,
  listPersonalChannels,
  PERSON_TOPICS,
} from '@octadash/db'
import { CircleCheckIcon, PlusIcon, SendIcon, TriangleAlertIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { ChannelDialog } from '@/components/channel-dialog'
import { DeleteChannelDialog } from '@/components/delete-channel-dialog'
import { PersonNotificationsForm } from '@/components/person-notifications-form'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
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
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

/** E-mail reaches a person at their account's address, so their own channels are chats and webhooks. */
const OWN_TYPES = (id: string) => id !== 'smtp' && id !== 'resend'

/**
 * Settings › Notifications: what reaches you and where, on top of the team's
 * channels. Your e-mail and your own channels, per topic, for every product or
 * some; then your own channels, added in a dialog.
 */
export default async function NotificationsPage() {
  const { org, user } = await requireOrg()
  const { db } = services()
  const [t, tc, format, settings, channels, products, mailer, last, dialog] = await Promise.all([
    getTranslations('notifications'),
    getTranslations('channels'),
    getFormatter(),
    getPersonSettings(db, org.id, user.id),
    listPersonalChannels(db, org.id, user.id),
    listProjects(db, org.id),
    findEmailChannel(db, org.id),
    lastNotifications(db, org.id),
    channelDialogProps(OWN_TYPES),
  ])
  const { types, labels, target, uiLocale } = dialog

  const addButton = (
    <ChannelDialog
      personal
      trigger={
        <Button variant="outline">
          <PlusIcon />
          {t('addChannel')}
        </Button>
      }
      types={types}
      values={{ integration: 'telegram', name: '', locale: uiLocale, config: {}, savedSecrets: [] }}
      labels={{ ...labels(false), intro: t('channelIntro') }}
    />
  )

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader title={t('title')} intro={t('intro')} />

      <SettingsCard title={t('whatTitle')}>
        {!mailer && (
          <p role="note" className="flex items-start gap-2 text-sm text-warn">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              {t.rich('noMailer', {
                link: (chunks) => (
                  <Link href="/settings/channels" className="underline underline-offset-4">
                    {chunks}
                  </Link>
                ),
              })}
            </span>
          </p>
        )}
        <PersonNotificationsForm
          topics={PERSON_TOPICS.map((topic) => ({
            id: topic,
            label: t(`topics.${topic}.label`),
            hint: t(`topics.${topic}.hint`),
            info: t(`topics.${topic}.info`),
            infoLabel: t('about', { name: t(`topics.${topic}.label`) }),
          }))}
          destinations={[
            { id: EMAIL, label: t('yourEmail', { email: user.email }) },
            ...channels.map((c) => ({ id: c.id, label: c.name })),
          ]}
          routes={settings.routes}
          products={products.map((p) => ({ id: p.id, name: p.name }))}
          projectIds={settings.projectIds}
          labels={{
            caption: t('caption'),
            topic: t('topic'),
            by: t('by'),
            scope: t('scope'),
            every: t('every'),
            some: t('some'),
            pickProducts: t('pickProducts'),
            save: t('save'),
            saved: t('saved'),
          }}
        />
      </SettingsCard>

      <SettingsCard title={t('channelsTitle')}>
        {channels.length === 0 ? (
          <Empty className="border border-dashed border-border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SendIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h3>{t('emptyTitle')}</h3>
              </EmptyTitle>
              <EmptyDescription>{t('emptyBody')}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>{addButton}</EmptyContent>
          </Empty>
        ) : (
          <>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {channels.map((channel) => {
                const sent = last.get(channel.id)
                const kind = CHANNEL_KIND[channel.integration] ?? 'webhook'
                const Icon = CHANNEL_ICON[kind]
                const config = (channel.config as Record<string, unknown>) ?? {}
                return (
                  <li key={channel.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                    <span className="mt-0.5 flex size-8 items-center justify-center rounded-lg bg-secondary">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{channel.name}</span>
                        <Badge variant="secondary">{tc(`kinds.${kind}`)}</Badge>
                      </p>
                      <p className="truncate text-sm text-muted-foreground">
                        {target(channel.integration, config)}
                      </p>
                      {sent ? (
                        <p className="flex items-center gap-1.5 text-xs">
                          {sent.ok ? (
                            <CircleCheckIcon className="size-3.5 text-ok" aria-hidden />
                          ) : (
                            <TriangleAlertIcon className="size-3.5 text-error" aria-hidden />
                          )}
                          <span className={sent.ok ? 'text-muted-foreground' : 'text-error'}>
                            {sent.ok
                              ? tc('lastOk', { when: format.relativeTime(sent.sent_at) })
                              : tc('lastFailed', {
                                  when: format.relativeTime(sent.sent_at),
                                  error: sent.error ?? '',
                                })}
                          </span>
                        </p>
                      ) : (
                        <p className="text-xs text-muted-foreground">{tc('neverSent')}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <TestChannelButton
                        personal
                        channelId={channel.id}
                        labels={{
                          trigger: tc('sendTest'),
                          sending: tc('testing'),
                          ok: tc('testOk'),
                        }}
                      />
                      <ChannelDialog
                        personal
                        trigger={
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={tc('editLabel', { name: channel.name })}
                          >
                            {tc('edit')}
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
                        labels={{ ...labels(true), intro: t('channelIntro') }}
                      />
                      <DeleteChannelDialog
                        personal
                        channelId={channel.id}
                        labels={{
                          trigger: tc('delete'),
                          title: tc('deleteTitle', { name: channel.name }),
                          body: t('deleteBody'),
                          cancel: tc('cancel'),
                        }}
                      />
                    </div>
                  </li>
                )
              })}
            </ul>
            <div>{addButton}</div>
          </>
        )}
      </SettingsCard>
    </div>
  )
}
