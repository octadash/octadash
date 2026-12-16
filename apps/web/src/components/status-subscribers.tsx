'use client'

import { Trash2Icon } from 'lucide-react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { deleteStatusSubscriberAction, saveStatusEmailChannelAction } from '@/actions/status-pages'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Badge } from './ui/badge'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * Who gets a page's updates by e-mail: the email channel that writes to them
 * (none: the page takes no subscribers) and the list of addresses.
 */
export function StatusSubscribers({
  pageId,
  channelId,
  channels,
  subscribers,
}: {
  pageId: string
  channelId: string | null
  channels: { id: string; name: string }[]
  subscribers: {
    id: string
    email: string
    systems: string | null
    confirmed: boolean
    since: string
  }[]
}) {
  const t = useTranslations('statusPages.subscribers')
  const confirmed = subscribers.filter((s) => s.confirmed).length
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t('intro')}</p>
      {channels.length === 0 ? (
        <p className="text-sm">
          {t('noChannel')}{' '}
          <Link href="/settings/channels" className="underline underline-offset-4">
            {t('addChannel')}
          </Link>
        </p>
      ) : (
        <ActionForm action={saveStatusEmailChannelAction} doneMessage={t('saved')}>
          <input type="hidden" name="pageId" value={pageId} />
          <Field
            label={t('channel')}
            hint={t('channelHint')}
            info={{ label: t('channelInfoLabel'), body: t('channelInfo') }}
          >
            <NativeSelect name="channel" defaultValue={channelId ?? ''} className="w-full sm:w-80">
              <NativeSelectOption value="">{t('off')}</NativeSelectOption>
              {channels.map((c) => (
                <NativeSelectOption key={c.id} value={c.id}>
                  {c.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <SubmitButton className="self-start">{t('save')}</SubmitButton>
        </ActionForm>
      )}
      <p className="text-sm font-medium">
        {t('count', { confirmed, pending: subscribers.length - confirmed })}
      </p>
      {subscribers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{channelId ? t('empty') : t('emptyOff')}</p>
      ) : (
        <ul className="flex max-h-96 flex-col divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {subscribers.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm">{s.email}</span>
              <Badge variant={s.confirmed ? 'secondary' : 'outline'}>
                {s.confirmed ? t('confirmed') : t('pending')}
              </Badge>
              <span className="text-xs text-muted-foreground">
                {s.systems ?? t('allSystems')} · {s.since}
              </span>
              <form action={deleteStatusSubscriberAction}>
                <input type="hidden" name="pageId" value={pageId} />
                <input type="hidden" name="subscriberId" value={s.id} />
                <SubmitButton variant="ghost" size="sm">
                  <Trash2Icon className="size-4" aria-hidden />
                  <span className="sr-only">{t('remove', { email: s.email })}</span>
                </SubmitButton>
              </form>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
