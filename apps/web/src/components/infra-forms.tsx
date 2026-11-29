'use client'

import { Trash2Icon } from 'lucide-react'
import { removeInfraAction, setInfraProductAction } from '@/actions/infra'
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
import { Button } from './ui/button'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * Whose a resource is (or every resource of a group): saved as soon as a
 * product is picked, and said in the live region next to it.
 */
export function InfraProductSelect({
  connection,
  resources,
  current,
  products,
  label,
  none,
  mixed,
  saved,
}: {
  connection: string
  resources: string[]
  /** The product slug now; '' for none, null when the group's resources differ. */
  current: string | null
  products: { slug: string; name: string }[]
  /** Accessible name: "Product of api". */
  label: string
  none: string
  /** Shown for a group whose resources belong to different products. */
  mixed?: string
  saved: string
}) {
  return (
    <ActionForm
      action={setInfraProductAction}
      className="flex items-center gap-2"
      doneMessage={saved}
    >
      <input type="hidden" name="connection" value={connection} />
      {resources.map((id) => (
        <input key={id} type="hidden" name="resource" value={id} />
      ))}
      <NativeSelect
        name="product"
        size="sm"
        aria-label={label}
        defaultValue={current ?? '*'}
        onChange={(event) => {
          if (event.currentTarget.value !== '*') event.currentTarget.form?.requestSubmit()
        }}
      >
        {current === null && mixed && (
          <NativeSelectOption value="*" disabled>
            {mixed}
          </NativeSelectOption>
        )}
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

export function RemoveInfraDialog({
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
        <ActionForm action={removeInfraAction} className="flex flex-col gap-3">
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
