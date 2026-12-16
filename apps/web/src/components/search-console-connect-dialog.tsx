'use client'

import { SearchIcon } from 'lucide-react'
import { useState } from 'react'
import { connectSearchConsoleAction, updateSearchConsoleAction } from '@/actions/search-console'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SetupGuide } from './setup-guide'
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

export interface SearchConsoleConnectLabels {
  button: string
  title: string
  body: string
  guideTitle: string
  guideOpen: string
  file: string
  fileHint: string
  keyInfoLabel: string
  keyInfo: string
  name: string
  nameHint: string
  submit: string
  cancel: string
}

/**
 * "Connect Search Console" (or "Change key" with `connection`): the JSON key
 * file of a service account added as a user of each site. Checked with
 * Google before saving; read on the server, kept encrypted, never sent back.
 */
export function SearchConsoleConnectDialog({
  labels,
  steps,
  guideUrl,
  connection,
  variant = 'default',
}: {
  labels: SearchConsoleConnectLabels
  steps: string[]
  guideUrl: string
  connection?: string
  variant?: 'default' | 'outline'
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <SearchIcon data-icon="inline-start" aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <SetupGuide
          url={guideUrl}
          steps={steps}
          open={labels.guideOpen}
          title={labels.guideTitle}
        />
        <ActionForm
          action={connection ? updateSearchConsoleAction : connectSearchConsoleAction}
          onDone={() => setOpen(false)}
        >
          {connection && <input type="hidden" name="connection" value={connection} />}
          <Field
            label={labels.file}
            hint={labels.fileHint}
            info={{ label: labels.keyInfoLabel, title: labels.file, body: labels.keyInfo }}
          >
            <Input name="keyFile" type="file" accept=".json,application/json" required />
          </Field>
          {!connection && (
            <Field label={labels.name} hint={labels.nameHint}>
              <Input name="name" maxLength={80} autoComplete="off" />
            </Field>
          )}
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
