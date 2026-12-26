'use client'

import { ExternalLinkIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { addStoreVendorAction, removeStoreVendorAction } from '@/actions/stores'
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

/** "Add vendor number": one more number whose sales go to Money. */
export function AddVendorDialog({
  connection,
  labels,
}: {
  connection: string
  labels: {
    add: string
    title: string
    body: string
    open: string
    number: string
    hint: string
    submit: string
    cancel: string
  }
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <PlusIcon data-icon="inline-start" aria-hidden />
          {labels.add}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <Button asChild variant="outline" size="sm" className="self-start">
          <a
            href="https://appstoreconnect.apple.com/itc/payments_and_financial_reports"
            target="_blank"
            rel="noreferrer"
          >
            {labels.open}
            <ExternalLinkIcon data-icon="inline-end" aria-hidden />
          </a>
        </Button>
        <ActionForm action={addStoreVendorAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="connection" value={connection} />
          <Field label={labels.number} hint={labels.hint}>
            <Input
              name="vendor"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              placeholder="80000001"
              maxLength={16}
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

export function RemoveVendorDialog({
  connection,
  number,
  labels,
}: {
  connection: string
  number: string
  labels: {
    trigger: string
    label: string
    title: string
    body: string
    cancel: string
    confirm: string
  }
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={labels.label}>
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={removeStoreVendorAction} className="flex flex-col gap-3">
          <input type="hidden" name="connection" value={connection} />
          <input type="hidden" name="vendor" value={number} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.confirm}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
