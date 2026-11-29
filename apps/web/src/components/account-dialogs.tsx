'use client'

import { useTranslations } from 'next-intl'
import { useState } from 'react'
import {
  accountBillAction,
  accountKeyAction,
  removeAccountAction,
  renameAccountAction,
} from '@/actions/accounts'
import { ActionForm } from './action-form'
import { Field } from './field'
import { FixedBillFields } from './fixed-bill-fields'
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
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'
import { Input } from './ui/input'

/** Rename, update the key, change the bill: one small dialog each. */
function FormDialog({
  button,
  title,
  body,
  action,
  connectionId,
  children,
}: {
  button: string
  title: string
  body: string
  action: Parameters<typeof ActionForm>[0]['action']
  connectionId: string
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          {button}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        <ActionForm action={action} onDone={() => setOpen(false)} className="flex flex-col gap-4">
          <input type="hidden" name="connection" value={connectionId} />
          {children}
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

export function RenameAccountDialog({
  connectionId,
  name,
}: {
  connectionId: string
  name: string
}) {
  const t = useTranslations('accounts.rename')
  return (
    <FormDialog
      button={t('button')}
      title={t('title')}
      body={t('body')}
      action={renameAccountAction}
      connectionId={connectionId}
    >
      <Field label={t('name')}>
        <Input name="name" required maxLength={80} defaultValue={name} />
      </Field>
      <SubmitButton className="self-end">{t('save')}</SubmitButton>
    </FormDialog>
  )
}

export function AccountKeyDialog({
  connectionId,
  provider,
  placeholder,
  help,
}: {
  connectionId: string
  provider: string
  placeholder: string
  /** Where the key is made and what it can do, in the viewer's language. */
  help: string
}) {
  const t = useTranslations('accounts.key')
  return (
    <FormDialog
      button={t('button')}
      title={t('title', { provider })}
      body={t('body')}
      action={accountKeyAction}
      connectionId={connectionId}
    >
      <Field
        label={t('label', { provider })}
        info={{ label: t('infoLabel'), title: t('label', { provider }), body: help }}
      >
        <Input
          type="password"
          name="key"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          className="font-mono"
        />
      </Field>
      <SubmitButton className="self-end">{t('save')}</SubmitButton>
    </FormDialog>
  )
}

export function AccountBillDialog({
  connectionId,
  bill,
}: {
  connectionId: string
  bill: {
    name: string
    amount: string
    currency: string
    every: 'month' | 'year'
    startsOn: string
  }
}) {
  const t = useTranslations('accounts.bill')
  return (
    <FormDialog
      button={t('button')}
      title={t('title')}
      body={t('body')}
      action={accountBillAction}
      connectionId={connectionId}
    >
      <FixedBillFields {...bill} />
      <SubmitButton className="self-end">{t('save')}</SubmitButton>
    </FormDialog>
  )
}

/** "Remove account", typed name to confirm: every product it served loses what was read. */
export function RemoveAccountDialog({
  connectionId,
  name,
  products,
  money = false,
}: {
  connectionId: string
  name: string
  /** "Pagebird and Lumen", or empty when none. */
  products: string
  /** A payment gateway: what goes is payments and subscriptions, not costs. */
  money?: boolean
}) {
  const t = useTranslations('accounts.remove')
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive">
          {t('button')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('title', { name })}</AlertDialogTitle>
          <AlertDialogDescription>
            {money
              ? products
                ? t('bodyMoney', { products })
                : t('bodyMoneyNone')
              : products
                ? t('body', { products })
                : t('bodyNone')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={removeAccountAction} className="flex flex-col gap-3">
          <input type="hidden" name="connection" value={connectionId} />
          <Field label={t('confirm', { name })}>
            <Input name="confirm" required autoComplete="off" />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('button')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
