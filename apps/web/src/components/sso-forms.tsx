'use client'

import { type ReactNode, useState } from 'react'
import { deleteSsoAction, saveSsoAction, verifySsoAction } from '@/actions/sso'
import { ActionForm } from './action-form'
import { CopyField } from './copy-field'
import { Field } from './field'
import { FormNotice } from './form-notice'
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

type Info = { label: string; title?: string; body: string }

export interface SsoDialogLabels {
  title: string
  intro: string
  callback: string
  callbackHint: string
  issuer: string
  issuerHint: string
  issuerInfo: Info
  clientId: string
  clientSecret: string
  clientSecretKeep: string
  domains: string
  domainsHint: string
  domainsInfo: Info
  role: string
  roleInfo: Info
  roles: { viewer: string; member: string; admin: string }
  save: string
  cancel: string
  copy: string
  copied: string
}

/**
 * Sets up or changes the organization's identity provider, in a dialog. The
 * callback address comes first: the provider asks for it before it gives the
 * client ID and secret.
 */
export function SsoDialog({
  trigger,
  callbackUrl,
  values,
  labels,
}: {
  trigger: ReactNode
  callbackUrl: string
  values?: { issuer: string; clientId: string; domains: string; defaultRole: string }
  labels: SsoDialogLabels
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.intro}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveSsoAction} onDone={() => setOpen(false)}>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm leading-none font-medium">{labels.callback}</span>
            <CopyField
              value={callbackUrl}
              label={labels.callback}
              copyLabel={labels.copy}
              copiedLabel={labels.copied}
            />
            <span className="text-xs text-muted-foreground">{labels.callbackHint}</span>
          </div>
          <Field label={labels.issuer} hint={labels.issuerHint} info={labels.issuerInfo}>
            <Input
              name="issuer"
              type="url"
              required
              defaultValue={values?.issuer}
              placeholder="https://login.example.com"
              autoComplete="off"
            />
          </Field>
          <Field label={labels.clientId}>
            <Input name="clientId" required defaultValue={values?.clientId} autoComplete="off" />
          </Field>
          <Field label={labels.clientSecret} hint={values ? labels.clientSecretKeep : undefined}>
            <Input name="clientSecret" type="password" required={!values} autoComplete="off" />
          </Field>
          <Field label={labels.domains} hint={labels.domainsHint} info={labels.domainsInfo}>
            <Input
              name="domains"
              required
              defaultValue={values?.domains}
              placeholder="example.com"
              autoComplete="off"
            />
          </Field>
          <Field label={labels.role} info={labels.roleInfo}>
            <NativeSelect name="defaultRole" defaultValue={values?.defaultRole ?? 'member'}>
              <NativeSelectOption value="viewer">{labels.roles.viewer}</NativeSelectOption>
              <NativeSelectOption value="member">{labels.roles.member}</NativeSelectOption>
              <NativeSelectOption value="admin">{labels.roles.admin}</NativeSelectOption>
            </NativeSelect>
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.cancel}
              </Button>
            </DialogClose>
            <SubmitButton>{labels.save}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** "Check DNS": looks for the TXT record now and says what it found. */
export function VerifySsoButton({ label }: { label: string }) {
  return (
    <ActionForm action={verifySsoAction} className="flex flex-wrap items-center gap-3">
      <SubmitButton>{label}</SubmitButton>
      <FormNotice />
    </ActionForm>
  )
}

export function DeleteSsoDialog({
  labels,
}: {
  labels: { trigger: string; title: string; body: string; cancel: string }
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="self-start text-muted-foreground hover:text-destructive">
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={deleteSsoAction} className="flex flex-col gap-3">
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.trigger}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
