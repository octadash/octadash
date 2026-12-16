'use client'

import { useId, useState } from 'react'
import { setFindingAcceptedAction, setSeoFindingAcceptedAction } from '@/actions/security'
import { ActionForm } from './action-form'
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
import { Label } from './ui/label'
import { Textarea } from './ui/textarea'

/** "Accept risk", with why: the reason stays on the finding for everyone. */
export function AcceptFindingDialog({
  findingId,
  path,
  labels,
  area = 'security',
}: {
  findingId: string
  path: string
  labels: { trigger: string; title: string; body: string; why: string; cancel: string }
  /** Whose finding: Security's or SEO's. */
  area?: 'security' | 'seo'
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm">
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm
          action={area === 'seo' ? setSeoFindingAcceptedAction : setFindingAcceptedAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-3"
        >
          <input type="hidden" name="findingId" value={findingId} />
          <input type="hidden" name="path" value={path} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={id}>{labels.why}</Label>
            <Textarea id={id} name="reason" required maxLength={1000} />
          </div>
          <FormNotice />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton>{labels.trigger}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Takes an accepted risk back: the finding is open again until a check finds it gone. */
export function UndoAcceptButton({
  findingId,
  path,
  label,
  area = 'security',
}: {
  findingId: string
  path: string
  label: string
  area?: 'security' | 'seo'
}) {
  return (
    <ActionForm action={area === 'seo' ? setSeoFindingAcceptedAction : setFindingAcceptedAction}>
      <input type="hidden" name="findingId" value={findingId} />
      <input type="hidden" name="accepted" value="false" />
      <input type="hidden" name="path" value={path} />
      <SubmitButton variant="ghost" size="sm">
        {label}
      </SubmitButton>
    </ActionForm>
  )
}
