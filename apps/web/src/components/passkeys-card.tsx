'use client'

import { useRouter } from 'next/navigation'
import { useFormatter, useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { deletePasskeyAction } from '@/actions/passkeys'
import { addPasskey, type PasskeyFailure, passkeysSupported } from '@/lib/passkeys'
import { ActionForm } from './action-form'
import { Field } from './field'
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
import { Button } from './ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'
import { Input } from './ui/input'

export interface PasskeyRow {
  id: string
  name: string
  /** The password manager or device that keeps it, when the browser says. */
  keeper?: string
  createdAt: string
}

/** A first guess for the name, so the list says which device each passkey is on. */
function deviceName(): string {
  const agent = navigator.userAgent
  if (/iPhone/.test(agent)) return 'iPhone'
  if (/iPad/.test(agent)) return 'iPad'
  if (/Android/.test(agent)) return 'Android'
  if (/Mac OS X/.test(agent)) return 'Mac'
  if (/Windows/.test(agent)) return 'Windows'
  if (/Linux/.test(agent)) return 'Linux'
  return ''
}

/** Settings › Profile: the passkeys that sign you in, one per device or password manager. */
export function PasskeysCard({ passkeys }: { passkeys: PasskeyRow[] }) {
  const t = useTranslations('settings.profilePage')
  const format = useFormatter()
  const [supported, setSupported] = useState(true)
  useEffect(() => setSupported(passkeysSupported()), [])
  return (
    <div className="flex flex-col gap-4">
      {passkeys.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('passkeysEmpty')}</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{passkey.name}</span>
                <span className="text-xs text-muted-foreground">
                  {[
                    passkey.keeper,
                    t('passkeyAdded', {
                      date: format.dateTime(new Date(passkey.createdAt), { dateStyle: 'medium' }),
                    }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              <RemovePasskey id={passkey.id} name={passkey.name} />
            </li>
          ))}
        </ul>
      )}
      {supported ? (
        <AddPasskey />
      ) : (
        <p className="text-sm text-muted-foreground">{t('passkeysUnsupported')}</p>
      )}
    </div>
  )
}

function AddPasskey() {
  const t = useTranslations('settings.profilePage')
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<PasskeyFailure>()
  const messages: Record<PasskeyFailure, string> = {
    cancelled: t('passkeyCancelled'),
    exists: t('passkeyExists'),
    stale: t('passkeyStale'),
    unknown: t('passkeyError'),
    failed: t('passkeyError'),
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setName(deviceName())
          setError(undefined)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button className="self-start">{t('addPasskey')}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('addPasskey')}</DialogTitle>
          <DialogDescription>{t('addPasskeyText')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault()
            setPending(true)
            setError(undefined)
            const result = await addPasskey(name.trim() || t('passkeyDefaultName'))
            setPending(false)
            if (result.ok) {
              setOpen(false)
              router.refresh()
            } else {
              setError(result.reason)
            }
          }}
        >
          <Field label={t('passkeyName')} hint={t('passkeyNameHint')}>
            <Input
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={60}
            />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {messages[error]}
            </p>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t('cancel')}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {t('passkeyCreate')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RemovePasskey({ id, name }: { id: string; name: string }) {
  const t = useTranslations('settings.profilePage')
  const [open, setOpen] = useState(false)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          aria-label={t('removePasskeyLabel', { name })}
        >
          {t('removePasskey')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('removePasskeyTitle', { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('removePasskeyText')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={deletePasskeyAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="id" value={id} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('removePasskey')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
