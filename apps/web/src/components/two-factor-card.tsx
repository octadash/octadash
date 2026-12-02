'use client'

import { useRouter } from 'next/navigation'
import { useActionState, useState } from 'react'
import {
  type BackupCodesState,
  confirmTwoFactorAction,
  disableTwoFactorAction,
  newBackupCodesAction,
  startTwoFactorAction,
  type TwoFactorSetup,
} from '@/actions/two-factor'
import { ActionForm } from './action-form'
import { CopyField } from './copy-field'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Badge } from './ui/badge'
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

export interface TwoFactorLabels {
  on: string
  off: string
  onText: string
  offText: string
  turnOn: string
  turnOff: string
  newCodes: string
  password: string
  passwordHint: string
  next: string
  cancel: string
  done: string
  scanTitle: string
  scanText: string
  qrAlt: string
  secret: string
  codesTitle: string
  codesText: string
  code: string
  codeHint: string
  confirm: string
  turnOffTitle: string
  turnOffText: string
  newCodesTitle: string
  newCodesText: string
  copy: string
  copied: string
}

/** Settings › Profile: two-step sign-in, turned on with an authenticator app. */
export function TwoFactorCard({ enabled, labels }: { enabled: boolean; labels: TwoFactorLabels }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <Badge variant={enabled ? 'ok' : 'outline'}>{enabled ? labels.on : labels.off}</Badge>
        <p className="text-sm text-muted-foreground">{enabled ? labels.onText : labels.offText}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {enabled ? (
          <>
            <NewCodesDialog labels={labels} />
            <TurnOffDialog labels={labels} />
          </>
        ) : (
          <TurnOnDialog labels={labels} />
        )}
      </div>
    </div>
  )
}

function BackupCodes({ codes, labels }: { codes: string[]; labels: TwoFactorLabels }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{labels.codesTitle}</h3>
      <p className="text-sm text-muted-foreground">{labels.codesText}</p>
      <CopyField
        value={codes.join('\n')}
        label={labels.codesTitle}
        copyLabel={labels.copy}
        copiedLabel={labels.copied}
        multiline
      />
    </div>
  )
}

function TurnOnDialog({ labels }: { labels: TwoFactorLabels }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  // A new key each time the dialog opens starts the steps over.
  const [round, setRound] = useState(0)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setRound((n) => n + 1)
      }}
    >
      <DialogTrigger asChild>
        <Button className="self-start">{labels.turnOn}</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <TurnOnSteps
          key={round}
          labels={labels}
          onDone={() => {
            setOpen(false)
            router.refresh()
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function TurnOnSteps({ labels, onDone }: { labels: TwoFactorLabels; onDone: () => void }) {
  const [state, action, pending] = useActionState<TwoFactorSetup, FormData>(
    startTwoFactorAction,
    {},
  )
  if (!state.setup) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{labels.turnOn}</DialogTitle>
          <DialogDescription>{labels.passwordHint}</DialogDescription>
        </DialogHeader>
        <form action={action} className="flex flex-col gap-4">
          <Field label={labels.password}>
            <Input name="password" type="password" autoComplete="current-password" required />
          </Field>
          {state.error && (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.cancel}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {labels.next}
            </Button>
          </div>
        </form>
      </>
    )
  }
  const { qr, secret, backupCodes } = state.setup
  return (
    <>
      <DialogHeader>
        <DialogTitle>{labels.scanTitle}</DialogTitle>
        <DialogDescription>{labels.scanText}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col items-start gap-3">
        {/* A data URL made on the server; next/image adds nothing here. */}
        {/* biome-ignore lint/performance/noImgElement: inline QR code */}
        <img src={qr} alt={labels.qrAlt} width={192} height={192} className="rounded-md bg-white" />
        {secret && (
          <Field label={labels.secret}>
            <CopyField
              value={secret}
              label={labels.secret}
              copyLabel={labels.copy}
              copiedLabel={labels.copied}
              multiline
            />
          </Field>
        )}
      </div>
      <BackupCodes codes={backupCodes} labels={labels} />
      <ActionForm action={confirmTwoFactorAction} onDone={onDone}>
        <Field label={labels.code} hint={labels.codeHint}>
          <Input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
          />
        </Field>
        <SubmitButton className="self-start">{labels.confirm}</SubmitButton>
      </ActionForm>
    </>
  )
}

function TurnOffDialog({ labels }: { labels: TwoFactorLabels }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="self-start">
          {labels.turnOff}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{labels.turnOffTitle}</DialogTitle>
          <DialogDescription>{labels.turnOffText}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={disableTwoFactorAction}
          onDone={() => {
            setOpen(false)
            router.refresh()
          }}
        >
          <Field label={labels.password}>
            <Input name="password" type="password" autoComplete="current-password" required />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.cancel}
              </Button>
            </DialogClose>
            <SubmitButton variant="destructive">{labels.turnOff}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

function NewCodesDialog({ labels }: { labels: TwoFactorLabels }) {
  const [open, setOpen] = useState(false)
  const [round, setRound] = useState(0)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setRound((n) => n + 1)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className="self-start">
          {labels.newCodes}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <NewCodesSteps key={round} labels={labels} />
      </DialogContent>
    </Dialog>
  )
}

function NewCodesSteps({ labels }: { labels: TwoFactorLabels }) {
  const [state, action, pending] = useActionState<BackupCodesState, FormData>(
    newBackupCodesAction,
    {},
  )
  return (
    <>
      <DialogHeader>
        <DialogTitle>{labels.newCodesTitle}</DialogTitle>
        <DialogDescription>{labels.newCodesText}</DialogDescription>
      </DialogHeader>
      {state.codes ? (
        <>
          <BackupCodes codes={state.codes} labels={labels} />
          <DialogClose asChild>
            <Button className="self-end">{labels.done}</Button>
          </DialogClose>
        </>
      ) : (
        <form action={action} className="flex flex-col gap-4">
          <Field label={labels.password}>
            <Input name="password" type="password" autoComplete="current-password" required />
          </Field>
          {state.error && (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.cancel}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {labels.newCodes}
            </Button>
          </div>
        </form>
      )}
    </>
  )
}
