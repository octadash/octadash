'use client'

import { KeyRoundIcon, MailIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import {
  connectEmailAction,
  removeEmailAction,
  setEmailProductAction,
  setEmailSecretAction,
  setEmailSelectorAction,
} from '@/actions/email'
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
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * "Connect an e-mail provider": picks Resend, Postmark or Amazon SES and
 * makes the webhook address. Nothing secret is typed here; the next page says
 * what to paste where.
 */
export function EmailConnectDialog({
  providers,
  labels,
  variant = 'default',
}: {
  providers: { id: string; name: string; hint: string }[]
  labels: {
    button: string
    title: string
    body: string
    provider: string
    name: string
    nameHint: string
    submit: string
    cancel: string
  }
  variant?: 'default' | 'outline'
}) {
  const [open, setOpen] = useState(false)
  const [provider, setProvider] = useState(providers[0]?.id ?? '')
  const hint = providers.find((p) => p.id === provider)?.hint
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <MailIcon data-icon="inline-start" aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <ActionForm action={connectEmailAction} onDone={() => setOpen(false)}>
          <Field label={labels.provider} hint={hint}>
            <NativeSelect
              name="provider"
              value={provider}
              onChange={(event) => setProvider(event.currentTarget.value)}
            >
              {providers.map((p) => (
                <NativeSelectOption key={p.id} value={p.id}>
                  {p.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label={labels.name} hint={labels.nameHint}>
            <Input name="name" maxLength={80} autoComplete="off" />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.cancel}
              </Button>
            </DialogClose>
            <SubmitButton>{labels.submit}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** "Paste the signing secret": the one Resend shows for the webhook. */
export function EmailSecretDialog({
  connection,
  labels,
  variant = 'default',
}: {
  connection: string
  labels: {
    button: string
    title: string
    body: string
    secret: string
    secretHint: string
    submit: string
    cancel: string
  }
  variant?: 'default' | 'outline'
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <KeyRoundIcon data-icon="inline-start" aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <ActionForm action={setEmailSecretAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="connection" value={connection} />
          <Field label={labels.secret} hint={labels.secretHint}>
            <Input
              name="secret"
              type="password"
              autoComplete="off"
              spellCheck={false}
              minLength={16}
              maxLength={210}
              required
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.cancel}
              </Button>
            </DialogClose>
            <SubmitButton>{labels.submit}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** Whose a sender is: saved as soon as a product is picked. */
export function EmailProductSelect({
  connection,
  sender,
  current,
  products,
  label,
  none,
  saved,
}: {
  connection: string
  sender: string
  /** The product slug now; '' for none. */
  current: string
  products: { slug: string; name: string }[]
  label: string
  none: string
  saved: string
}) {
  return (
    <ActionForm
      action={setEmailProductAction}
      className="flex items-center gap-2"
      doneMessage={saved}
    >
      <input type="hidden" name="connection" value={connection} />
      <input type="hidden" name="sender" value={sender} />
      <NativeSelect
        name="product"
        size="sm"
        aria-label={label}
        defaultValue={current}
        onChange={(event) => event.currentTarget.form?.requestSubmit()}
      >
        <NativeSelectOption value="">{none}</NativeSelectOption>
        {products.map((p) => (
          <NativeSelectOption key={p.slug} value={p.slug}>
            {p.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </ActionForm>
  )
}

/** The DKIM selector of a sender's domain, for when the provider's is not the one in DNS. */
export function EmailSelectorForm({
  connection,
  sender,
  current,
  labels,
}: {
  connection: string
  sender: string
  current: string
  labels: { field: string; placeholder: string; save: string; saved: string }
}) {
  return (
    <ActionForm
      action={setEmailSelectorAction}
      className="flex items-center gap-2"
      doneMessage={labels.saved}
    >
      <input type="hidden" name="connection" value={connection} />
      <input type="hidden" name="sender" value={sender} />
      <Input
        name="selector"
        defaultValue={current}
        aria-label={labels.field}
        placeholder={labels.placeholder}
        maxLength={100}
        autoComplete="off"
        spellCheck={false}
        className="h-8 w-36"
      />
      <SubmitButton size="sm" variant="outline">
        {labels.save}
      </SubmitButton>
    </ActionForm>
  )
}

export function RemoveEmailDialog({
  connection,
  labels,
}: {
  connection: string
  labels: { trigger: string; title: string; body: string; cancel: string; confirm: string }
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" className="text-destructive hover:text-destructive">
          <Trash2Icon data-icon="inline-start" aria-hidden />
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={removeEmailAction} className="flex flex-col gap-3">
          <input type="hidden" name="connection" value={connection} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.confirm}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
