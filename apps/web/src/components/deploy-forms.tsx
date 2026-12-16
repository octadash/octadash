'use client'

import { KeyRoundIcon, RocketIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import {
  connectDeploysAction,
  removeDeploysAction,
  setDeployProductAction,
  setDeploySecretAction,
} from '@/actions/deploys'
import { ActionForm } from './action-form'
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
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * "Connect GitHub or Vercel": picks the platform and makes the webhook
 * address. Nothing secret is typed here; the next page says what to paste
 * where.
 */
export function DeployConnectDialog({
  platforms,
  labels,
  variant = 'default',
}: {
  platforms: { id: string; name: string; hint: string }[]
  labels: {
    button: string
    title: string
    body: string
    platform: string
    name: string
    nameHint: string
    submit: string
    cancel: string
  }
  variant?: 'default' | 'outline'
}) {
  const [open, setOpen] = useState(false)
  const [platform, setPlatform] = useState(platforms[0]?.id ?? '')
  const hint = platforms.find((p) => p.id === platform)?.hint
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <RocketIcon data-icon="inline-start" aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <ActionForm action={connectDeploysAction} onDone={() => setOpen(false)}>
          <Field label={labels.platform} hint={hint}>
            <NativeSelect
              name="platform"
              value={platform}
              onChange={(event) => setPlatform(event.currentTarget.value)}
            >
              {platforms.map((p) => (
                <NativeSelectOption key={p.id} value={p.id}>
                  {p.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label={labels.name} hint={labels.nameHint}>
            <Input name="name" maxLength={80} autoComplete="off" />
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

/** "Paste Vercel's secret": the one Vercel shows once, when the webhook is made. */
export function DeploySecretDialog({
  connection,
  labels,
  variant = 'default',
}: {
  connection: string
  labels: {
    button: string
    title: string
    body: string
    secret: string
    secretHint: string
    submit: string
    cancel: string
  }
  variant?: 'default' | 'outline'
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <KeyRoundIcon data-icon="inline-start" aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <ActionForm action={setDeploySecretAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="connection" value={connection} />
          <Field label={labels.secret} hint={labels.secretHint}>
            <Input
              name="secret"
              type="password"
              autoComplete="off"
              spellCheck={false}
              minLength={16}
              maxLength={200}
              required
            />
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

/** Whose a repository or project is: saved as soon as a product is picked. */
export function DeployProductSelect({
  connection,
  target,
  current,
  products,
  label,
  none,
  saved,
}: {
  connection: string
  target: string
  /** The product slug now; '' for none. */
  current: string
  products: { slug: string; name: string }[]
  label: string
  none: string
  saved: string
}) {
  return (
    <ActionForm
      action={setDeployProductAction}
      className="flex items-center gap-2"
      doneMessage={saved}
    >
      <input type="hidden" name="connection" value={connection} />
      <input type="hidden" name="target" value={target} />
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

export function RemoveDeploysDialog({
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
        <ActionForm action={removeDeploysAction} className="flex flex-col gap-3">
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
