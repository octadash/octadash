'use client'

import { MonitorSmartphoneIcon } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import { useState } from 'react'
import { signOutOtherSessionsAction, signOutSessionAction } from '@/actions/sessions'
import type { SessionRow } from '@/lib/sessions'
import { ActionForm } from './action-form'
import { SubmitButton } from './submit-button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog'
import { Badge } from './ui/badge'
import { Button } from './ui/button'

/** Settings › Profile › Sessions: where you are signed in, and signing the others out. */
export function SessionsCard({ sessions }: { sessions: SessionRow[] }) {
  const t = useTranslations('settings.profilePage.sessions')
  const format = useFormatter()
  const others = sessions.filter((s) => !s.current).length
  const nameOf = (s: SessionRow) =>
    s.browser && s.os
      ? t('browserOn', { browser: s.browser, os: s.os })
      : s.browser || s.os || t('unknownDevice')
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col divide-y rounded-md border">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="flex min-w-0 items-center gap-3">
              <MonitorSmartphoneIcon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <div className="flex min-w-0 flex-col">
                <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {nameOf(s)}
                  {s.current && <Badge variant="brand">{t('thisDevice')}</Badge>}
                </span>
                <span className="text-xs text-muted-foreground">
                  {[
                    s.ip,
                    t('signedIn', { date: format.dateTime(s.createdAt, { dateStyle: 'medium' }) }),
                    s.current ? null : t('lastSeen', { ago: format.relativeTime(s.lastSeen) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            </div>
            {!s.current && <SignOutOne id={s.id} name={nameOf(s)} />}
          </li>
        ))}
      </ul>
      {others > 0 ? (
        <SignOutOthers count={others} />
      ) : (
        <p className="text-sm text-muted-foreground">{t('onlyThis')}</p>
      )}
    </div>
  )
}

function SignOutOne({ id, name }: { id: string; name: string }) {
  const t = useTranslations('settings.profilePage.sessions')
  const [open, setOpen] = useState(false)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          aria-label={t('signOutLabel', { name })}
        >
          {t('signOut')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('signOutTitle', { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('signOutText')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={signOutSessionAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="id" value={id} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('signOut')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function SignOutOthers({ count }: { count: number }) {
  const t = useTranslations('settings.profilePage.sessions')
  const [open, setOpen] = useState(false)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" className="self-start">
          {t('signOutOthers')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('signOutOthersTitle', { count })}</AlertDialogTitle>
          <AlertDialogDescription>{t('signOutOthersText')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={signOutOtherSessionsAction} onDone={() => setOpen(false)}>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('signOutOthers')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
