'use client'

import { SmartphoneIcon } from 'lucide-react'
import { useState } from 'react'
import { connectPlayAction, updatePlayAction } from '@/actions/play'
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
import { Textarea } from './ui/textarea'

export interface PlayConnectLabels {
  button: string
  title: string
  body: string
  guideTitle: string
  guideOpen: string
  file: string
  fileHint: string
  keyInfoLabel: string
  keyInfo: string
  bucket: string
  bucketHint: string
  packages: string
  packagesHint: string
  name: string
  nameHint: string
  submit: string
  cancel: string
}

/**
 * "Connect Google Play" (or "Change" with `connection`): the JSON key file of
 * a read-only service account, the reports bucket and, optionally, the
 * package names. Checked with Google before saving; the file is read on the
 * server and kept encrypted, and never comes back to the browser.
 */
export function PlayConnectDialog({
  labels,
  steps,
  guideUrl,
  connection,
  bucket,
  packages,
  variant = 'default',
}: {
  labels: PlayConnectLabels
  /** The guide's steps, in the viewer's language. */
  steps: string[]
  guideUrl: string
  /** Set: changes this account instead of connecting a new one (the key file is then optional). */
  connection?: string
  bucket?: string
  packages?: string[]
  variant?: 'default' | 'outline'
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <SmartphoneIcon data-icon="inline-start" aria-hidden />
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
          action={connection ? updatePlayAction : connectPlayAction}
          onDone={() => setOpen(false)}
        >
          {connection && <input type="hidden" name="connection" value={connection} />}
          <Field
            label={labels.file}
            hint={labels.fileHint}
            info={{ label: labels.keyInfoLabel, title: labels.file, body: labels.keyInfo }}
          >
            <Input
              name="keyFile"
              type="file"
              accept=".json,application/json"
              required={!connection}
            />
          </Field>
          <Field label={labels.bucket} hint={labels.bucketHint}>
            <Input
              name="bucket"
              autoComplete="off"
              spellCheck={false}
              placeholder="gs://pubsite_prod_rev_01234567890987654321"
              defaultValue={bucket ? `gs://${bucket}` : undefined}
              required
            />
          </Field>
          <Field label={labels.packages} hint={labels.packagesHint}>
            <Textarea
              name="packages"
              rows={2}
              spellCheck={false}
              autoComplete="off"
              placeholder="com.example.app"
              defaultValue={packages?.join('\n')}
            />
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
