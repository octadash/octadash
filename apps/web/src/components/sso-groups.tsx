'use client'

import { PlusIcon } from 'lucide-react'
import { type ReactNode, useState, useTransition } from 'react'
import {
  deleteSsoGroupRuleAction,
  makeScimTokenAction,
  saveSsoGroupRuleAction,
  saveSsoGroupSettingsAction,
  stopScimTokenAction,
} from '@/actions/sso'
import { type AccessChoice, AccessFields, type AccessLabels } from './access-fields'
import { ActionForm } from './action-form'
import { CopyField } from './copy-field'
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

type Info = { label: string; title?: string; body: string }

function Buttons({ cancel, save }: { cancel: string; save: string }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <DialogClose asChild>
        <Button type="button" variant="outline">
          {cancel}
        </Button>
      </DialogClose>
      <SubmitButton>{save}</SubmitButton>
    </div>
  )
}

export interface GroupSettingsLabels {
  trigger: string
  title: string
  intro: string
  claim: string
  claimHint: string
  claimInfo: Info
  required: string
  requiredHint: string
  save: string
  cancel: string
}

/** Which claim or attribute holds the groups, and whether a listed group is required. */
export function SsoGroupSettingsDialog({
  values,
  labels,
}: {
  values: { claim: string; required: boolean }
  labels: GroupSettingsLabels
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">{labels.trigger}</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.intro}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={saveSsoGroupSettingsAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-4"
        >
          <Field label={labels.claim} hint={labels.claimHint} info={labels.claimInfo}>
            <Input
              name="claim"
              defaultValue={values.claim}
              placeholder="groups"
              autoComplete="off"
              maxLength={256}
            />
          </Field>
          <div className="flex items-start gap-2">
            <Checkbox
              id="sso-groups-required"
              name="required"
              defaultChecked={values.required}
              aria-describedby="sso-groups-required-hint"
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="sso-groups-required">{labels.required}</Label>
              <span id="sso-groups-required-hint" className="text-xs text-muted-foreground">
                {labels.requiredHint}
              </span>
            </div>
          </div>
          <Buttons cancel={labels.cancel} save={labels.save} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

export interface GroupRuleLabels {
  title: string
  intro: string
  group: string
  groupHint: string
  role: string
  roles: { viewer: string; member: string; admin: string }
  adminSeesAll: string
  save: string
  cancel: string
  access: AccessLabels
}

/** Adds or changes what one group of the provider gives. */
export function SsoGroupRuleDialog({
  trigger,
  value,
  products,
  groups,
  labels,
}: {
  trigger: ReactNode
  value?: { group: string; role: string; access: AccessChoice }
  products: { id: string; name: string }[]
  groups: { id: string; name: string; count: number }[]
  labels: GroupRuleLabels
}) {
  const [open, setOpen] = useState(false)
  const [role, setRole] = useState(value?.role ?? 'member')
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.intro}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={saveSsoGroupRuleAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-4"
        >
          {value && <input type="hidden" name="was" value={value.group} />}
          <Field label={labels.group} hint={labels.groupHint}>
            <Input
              name="group"
              required
              defaultValue={value?.group}
              autoComplete="off"
              maxLength={256}
            />
          </Field>
          <Field label={labels.role}>
            <NativeSelect name="role" value={role} onChange={(e) => setRole(e.target.value)}>
              <NativeSelectOption value="viewer">{labels.roles.viewer}</NativeSelectOption>
              <NativeSelectOption value="member">{labels.roles.member}</NativeSelectOption>
              <NativeSelectOption value="admin">{labels.roles.admin}</NativeSelectOption>
            </NativeSelect>
          </Field>
          {role === 'admin' ? (
            <p className="text-sm text-muted-foreground">{labels.adminSeesAll}</p>
          ) : (
            <AccessFields
              products={products}
              groups={groups}
              value={value?.access ?? { projectIds: null, groupIds: [], areas: null }}
              labels={labels.access}
            />
          )}
          <Buttons cancel={labels.cancel} save={labels.save} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** Removes one group's rule, after asking. */
export function DeleteSsoGroupRule({
  group,
  labels,
}: {
  group: string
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
        <ActionForm action={deleteSsoGroupRuleAction} className="flex flex-col gap-3">
          <input type="hidden" name="group" value={group} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.trigger}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export interface ScimTokenLabels {
  trigger: string
  title: string
  intro: string
  replaces: string | null
  create: string
  once: string
  token: string
  url: string
  done: string
  cancel: string
  copy: string
  copied: string
}

/** Makes the SCIM token and shows it once, with the address the directory calls. */
export function ScimTokenDialog({
  url,
  disabled,
  labels,
}: {
  url: string
  disabled?: boolean
  labels: ScimTokenLabels
}) {
  const [open, setOpen] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const copy = { copyLabel: labels.copy, copiedLabel: labels.copied }
  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setToken(null)
      setError(null)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={disabled}>
          <PlusIcon data-icon="inline-start" aria-hidden />
          {labels.trigger}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.intro}</DialogDescription>
        </DialogHeader>
        {token ? (
          <div role="status" className="flex flex-col gap-4">
            <p className="text-sm font-medium text-ok">{labels.once}</p>
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{labels.url}</span>
              <CopyField value={url} label={labels.url} {...copy} />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{labels.token}</span>
              <CopyField value={token} label={labels.token} {...copy} />
            </div>
            <div className="flex justify-end">
              <DialogClose asChild>
                <Button>{labels.done}</Button>
              </DialogClose>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {labels.replaces && <p className="text-sm text-warn">{labels.replaces}</p>}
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
              <Button
                disabled={pending}
                aria-busy={pending}
                onClick={() =>
                  start(async () => {
                    const result = await makeScimTokenAction()
                    if ('token' in result) setToken(result.token)
                    else setError(result.error)
                  })
                }
              >
                {labels.create}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Stops the SCIM token, after asking. */
export function StopScimToken({
  labels,
}: {
  labels: { trigger: string; title: string; body: string; cancel: string }
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="text-muted-foreground hover:text-destructive">
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={stopScimTokenAction} className="flex flex-col gap-3">
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.trigger}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
