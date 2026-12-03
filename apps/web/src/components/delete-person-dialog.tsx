'use client'

import { useState } from 'react'
import { deletePersonAction } from '@/actions/privacy'
import { ActionForm } from './action-form'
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
import { Input } from './ui/input'

/**
 * Deleting a person's data: asks for the id the app sends for them, then
 * stays open to say how many rows were found, so the person can delete the
 * next id or close.
 */
export function DeletePersonDialog({
  slug,
  labels,
}: {
  slug: string
  labels: {
    trigger: string
    title: string
    body: string
    id: string
    idHint: string
    close: string
    confirm: string
  }
}) {
  const [typed, setTyped] = useState('')
  return (
    <AlertDialog onOpenChange={(open) => !open && setTyped('')}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" className="shrink-0">
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm
          action={deletePersonAction}
          className="flex flex-col gap-3"
          onDone={() => setTyped('')}
        >
          <input type="hidden" name="slug" value={slug} />
          <Field label={labels.id} hint={labels.idHint}>
            <Input
              name="person"
              value={typed}
              maxLength={200}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <FormNotice />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.close}</AlertDialogCancel>
            <SubmitButton variant="destructive" disabled={typed.trim() === ''}>
              {labels.confirm}
            </SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
