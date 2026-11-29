'use client'

import { ServerIcon } from 'lucide-react'
import { useState } from 'react'
import { connectInfraAction, updateInfraKeyAction } from '@/actions/infra'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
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

export interface InfraConnectLabels {
  button: string
  title: string
  body: string
  url: string
  urlHint: string
  name: string
  nameHint: string
  key: string
  keyInfoLabel: string
  keyInfo: string
  submit: string
  cancel: string
}

/**
 * "Connect Coolify" (or "Change token" with `connection`): the address and a
 * read-only API token, checked before saving.
 */
export function InfraConnectDialog({
  labels,
  connection,
  url,
  variant = 'default',
}: {
  labels: InfraConnectLabels
  /** Set: changes this connection's token instead of making a new one. */
  connection?: string
  url?: string
  variant?: 'default' | 'outline'
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <ServerIcon data-icon="inline-start" aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={connection ? updateInfraKeyAction : connectInfraAction}
          onDone={() => setOpen(false)}
        >
          <input type="hidden" name="platform" value="coolify" />
          {connection && <input type="hidden" name="connection" value={connection} />}
          <Field label={labels.url} hint={labels.urlHint}>
            <Input
              name="url"
              type="url"
              inputMode="url"
              autoComplete="url"
              placeholder="https://coolify.example.com"
              defaultValue={url}
              required
            />
          </Field>
          {!connection && (
            <Field label={labels.name} hint={labels.nameHint}>
              <Input name="name" maxLength={80} autoComplete="off" />
            </Field>
          )}
          <Field
            label={labels.key}
            info={{ label: labels.keyInfoLabel, title: labels.key, body: labels.keyInfo }}
          >
            <Input name="key" type="password" autoComplete="off" spellCheck={false} required />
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
