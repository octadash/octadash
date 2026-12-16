'use client'

import { type ReactNode, useId, useState } from 'react'
import { deleteAiSettingsAction, saveAiSettingsAction, testAiSettingsAction } from '@/actions/ai'
import { ActionForm } from './action-form'
import { Field } from './field'
import { FormNotice } from './form-notice'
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
import { Checkbox } from './ui/checkbox'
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
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

type Provider = 'openai' | 'anthropic' | 'openrouter'
type Info = { label: string; title?: string; body: string }

export interface AiDialogLabels {
  title: string
  intro: string
  provider: string
  providers: Record<Provider, string>
  model: string
  modelHint: string
  modelInfo: Info
  key: string
  keyHint: Record<Provider, string>
  keyKeep: string
  keyInfo: Info
  enabled: string
  enabledHint: string
  save: string
  cancel: string
}

/**
 * Connects the organization's own AI provider, in a dialog. The key is typed
 * here only, never in a chat, and is never shown back. Off until the box is
 * ticked.
 */
export function AiDialog({
  trigger,
  values,
  defaults,
  labels,
}: {
  trigger: ReactNode
  /** The saved settings; without them, a first setup that needs a key. */
  values?: { provider: Provider; model: string; enabled: boolean }
  /** The model each provider runs when the field is left blank. */
  defaults: Record<Provider, string>
  labels: AiDialogLabels
}) {
  const [open, setOpen] = useState(false)
  const [provider, setProvider] = useState<Provider>(values?.provider ?? 'anthropic')
  const [enabled, setEnabled] = useState(values?.enabled ?? false)
  const id = useId()
  // The saved model belongs to the saved provider; another provider starts blank.
  const model = values && values.provider === provider ? values.model : ''
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.intro}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveAiSettingsAction} onDone={() => setOpen(false)}>
          <Field label={labels.provider}>
            <NativeSelect
              name="provider"
              value={provider}
              onChange={(event) => setProvider(event.target.value as Provider)}
            >
              {(['anthropic', 'openai', 'openrouter'] as const).map((p) => (
                <NativeSelectOption key={p} value={p}>
                  {labels.providers[p]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label={labels.model} hint={labels.modelHint} info={labels.modelInfo}>
            <Input
              key={provider}
              name="model"
              defaultValue={model}
              placeholder={defaults[provider]}
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-sm"
            />
          </Field>
          <Field
            label={labels.key}
            hint={
              values?.provider === provider
                ? `${labels.keyKeep} ${labels.keyHint[provider]}`
                : labels.keyHint[provider]
            }
            info={labels.keyInfo}
          >
            <Input
              name="key"
              type="password"
              required={values?.provider !== provider}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <div className="flex items-start gap-2">
            <Checkbox
              id={`${id}-enabled`}
              name="enabled"
              value="on"
              checked={enabled}
              onCheckedChange={(on) => setEnabled(on === true)}
              aria-describedby={`${id}-enabled-hint`}
              className="mt-0.5"
            />
            <span className="flex flex-col gap-0.5">
              <Label htmlFor={`${id}-enabled`}>{labels.enabled}</Label>
              <span id={`${id}-enabled-hint`} className="text-xs text-muted-foreground">
                {labels.enabledHint}
              </span>
            </span>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.cancel}
              </Button>
            </DialogClose>
            <SubmitButton>{labels.save}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** "Test": one short question with the saved key, and what came back. */
export function TestAiButton({ label }: { label: string }) {
  return (
    <ActionForm action={testAiSettingsAction} className="flex flex-wrap items-center gap-3">
      <SubmitButton variant="outline">{label}</SubmitButton>
      <FormNotice />
    </ActionForm>
  )
}

export function DeleteAiDialog({
  labels,
}: {
  labels: { trigger: string; title: string; body: string; cancel: string }
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="self-start text-muted-foreground hover:text-destructive">
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={deleteAiSettingsAction} className="flex flex-col gap-3">
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.trigger}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
