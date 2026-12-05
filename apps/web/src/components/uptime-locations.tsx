'use client'

import { PROBE_WAYS, probeSnippet } from '@octadash/snippets/probe'
import { PlusIcon } from 'lucide-react'
import { useState, useTransition } from 'react'
import { createUptimeLocationAction, deleteUptimeLocationAction } from '@/actions/uptime-locations'
import { ActionForm } from './action-form'
import { CodeTabs } from './code-tabs'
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

export interface NewLocationLabels {
  /** The button and the dialog's title: "Add location". */
  title: string
  intro: string
  name: string
  nameHint: string
  namePlaceholder: string
  create: string
  once: string
  run: string
  ways: Record<(typeof PROBE_WAYS)[number], string>
  waysLabel: string
  after: string
  copy: string
  copied: string
  cancel: string
  done: string
}

/**
 * A new place: a name, then the command to run on the other server with its
 * token, shown once. Closing the dialog forgets the token.
 */
export function NewUptimeLocation({
  labels,
  ingestUrl,
}: {
  labels: NewLocationLabels
  ingestUrl: string
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setToken(null)
      setName('')
      setError(null)
    }
  }
  const tabs = token
    ? PROBE_WAYS.map((way) => {
        const snippet = probeSnippet(way, ingestUrl, token)
        return { id: way, label: labels.ways[way], file: snippet.file, code: snippet.code }
      })
    : []

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <PlusIcon data-icon="inline-start" aria-hidden />
          {labels.title}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.intro}</DialogDescription>
        </DialogHeader>
        {token ? (
          <div role="status" className="flex min-w-0 flex-col gap-4">
            <p className="text-sm font-medium text-ok">{labels.once}</p>
            <div className="flex min-w-0 flex-col gap-2">
              <h3 className="text-sm font-medium">{labels.run}</h3>
              <CodeTabs
                tabs={tabs}
                label={labels.waysLabel}
                copy={labels.copy}
                copied={labels.copied}
              />
            </div>
            <p className="text-sm text-muted-foreground">{labels.after}</p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <DialogClose asChild>
                <Button>{labels.done}</Button>
              </DialogClose>
            </div>
          </div>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              start(async () => {
                const answer = await createUptimeLocationAction(name)
                if ('error' in answer) setError(answer.error)
                else setToken(answer.token)
              })
            }}
          >
            <Field label={labels.name} hint={labels.nameHint}>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={60}
                placeholder={labels.namePlaceholder}
                required
                autoFocus
              />
            </Field>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {labels.cancel}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending}>
                {labels.create}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function DeleteUptimeLocation({
  id,
  labels,
}: {
  id: string
  labels: { trigger: string; title: string; body: string; cancel: string }
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive">
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={deleteUptimeLocationAction} className="flex flex-col gap-3">
          <input type="hidden" name="id" value={id} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.trigger}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
