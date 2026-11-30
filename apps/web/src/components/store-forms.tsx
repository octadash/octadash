'use client'

import { Trash2Icon } from 'lucide-react'
import { removeStoreAction, setStoreAppProductAction } from '@/actions/stores'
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
 * Whose an app is: saved as soon as a product is picked (Apple is asked for
 * its reports then), and said in the live region next to it.
 */
export function StoreAppProductSelect({
  connection,
  app,
  current,
  products,
  label,
  none,
  saved,
}: {
  connection: string
  app: string
  /** The product slug now; '' for none. */
  current: string
  products: { slug: string; name: string }[]
  /** Accessible name: "Product of Notes". */
  label: string
  none: string
  saved: string
}) {
  return (
    <ActionForm
      action={setStoreAppProductAction}
      className="flex flex-col gap-1"
      doneMessage={saved}
    >
      <input type="hidden" name="connection" value={connection} />
      <input type="hidden" name="app" value={app} />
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

export function RemoveStoreDialog({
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
        <ActionForm action={removeStoreAction} className="flex flex-col gap-3">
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
