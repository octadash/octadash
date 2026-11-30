'use client'

import { SmartphoneIcon } from 'lucide-react'
import { useState } from 'react'
import { connectStoreAction, updateStoreKeyAction } from '@/actions/stores'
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

export interface StoreConnectLabels {
  button: string
  title: string
  body: string
  guideTitle: string
  guideOpen: string
  issuer: string
  issuerHint: string
  keyId: string
  keyIdHint: string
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
 * "Connect App Store Connect" (or "Change key" with `connection`): the
 * Issuer ID, the Key ID and the .p8 file of a Team key with the Admin role,
 * checked with Apple before saving. The file is read on the server and kept
 * encrypted; it never comes back to the browser.
 */
export function StoreConnectDialog({
  labels,
  steps,
  guideUrl,
  connection,
  issuer,
  variant = 'default',
}: {
  labels: StoreConnectLabels
  /** The guide's steps, in the viewer's language. */
  steps: string[]
  guideUrl: string
  /** Set: changes this account's key instead of connecting a new one. */
  connection?: string
  issuer?: string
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
          action={connection ? updateStoreKeyAction : connectStoreAction}
          onDone={() => setOpen(false)}
        >
          <input type="hidden" name="platform" value="app-store-connect" />
          {connection && <input type="hidden" name="connection" value={connection} />}
          <Field label={labels.issuer} hint={labels.issuerHint}>
            <Input
              name="issuerId"
              autoComplete="off"
              spellCheck={false}
              placeholder="69a6de70-…"
              defaultValue={issuer}
              required
            />
          </Field>
          <Field label={labels.keyId} hint={labels.keyIdHint}>
            <Input
              name="keyId"
              autoComplete="off"
              spellCheck={false}
              placeholder="2X9R4HXF34"
              maxLength={12}
              required
            />
          </Field>
          <Field
            label={labels.file}
            hint={labels.fileHint}
            info={{ label: labels.keyInfoLabel, title: labels.file, body: labels.keyInfo }}
          >
            <Input name="p8" type="file" accept=".p8,application/pkcs8,text/plain" required />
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
