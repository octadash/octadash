'use client'

import {
  cleanScopes,
  isEmptyScopes,
  TOKEN_PRESETS,
  type TokenScopes,
} from '@octadash/db/token-scopes'
import { PlusIcon } from 'lucide-react'
import { useState, useTransition } from 'react'
import { createApiTokenAction, revokeApiTokenAction } from '@/actions/api-tokens'
import { ActionForm } from './action-form'
import { CopyField } from './copy-field'
import { Field } from './field'
import { type ScopeLabels, ScopePicker } from './scope-picker'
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

export interface NewTokenLabels {
  /** The button and the dialog's title: "New token". */
  title: string
  intro: string
  name: string
  nameHint: string
  namePlaceholder: string
  scopes: ScopeLabels
  create: string
  nothing: string
  once: string
  token: string
  header: string
  headerNote: string
  copy: string
  copied: string
  cancel: string
  done: string
}

/**
 * The manual token, for scripts, CI and apps that cannot sign in: a name and
 * what it may touch, then the token shown once with the header that carries
 * it. Closing the dialog forgets the token. AI apps connect with the address
 * alone and sign in instead.
 */
export function NewApiToken({ labels }: { labels: NewTokenLabels }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<TokenScopes>(cleanScopes(TOKEN_PRESETS.read))
  const [token, setToken] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const empty = isEmptyScopes(scopes)
  const copy = { copyLabel: labels.copy, copiedLabel: labels.copied }

  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setToken(null)
      setName('')
      setScopes(cleanScopes(TOKEN_PRESETS.read))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline">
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
          <div role="status" className="flex flex-col gap-4">
            <p className="text-sm font-medium text-ok">{labels.once}</p>
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{labels.token}</span>
              <CopyField value={token} label={labels.token} {...copy} />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{labels.header}</span>
              <CopyField value={`Authorization: Bearer ${token}`} label={labels.header} {...copy} />
              <p className="text-xs text-muted-foreground">{labels.headerNote}</p>
            </div>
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
              if (empty) return
              start(async () => {
                const { token } = await createApiTokenAction(name, scopes)
                setToken(token)
              })
            }}
          >
            <Field label={labels.name} hint={labels.nameHint}>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                placeholder={labels.namePlaceholder}
                required
                autoFocus
              />
            </Field>
            <ScopePicker scopes={scopes} onChange={setScopes} labels={labels.scopes} />
            {empty && <p className="text-sm text-warn">{labels.nothing}</p>}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {labels.cancel}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending || empty}>
                {labels.create}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function RevokeApiToken({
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
        <ActionForm action={revokeApiTokenAction} className="flex flex-col gap-3">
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
