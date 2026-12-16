'use client'

import { ExternalLinkIcon, ListTodoIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import {
  connectTrackerAction,
  openExternalIssueAction,
  removeTrackerAction,
} from '@/actions/trackers'
import { useCanAct } from '@/components/can-act'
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
import { Textarea } from './ui/textarea'

export interface TrackerKind {
  id: string
  name: string
  place: string
  placeExample: string
  tokenHelp: string
}

/** "Connect a tracker": GitHub Issues, Linear or Jira, its token and where issues go. */
export function TrackerConnectDialog({
  kinds,
  labels,
  variant = 'default',
}: {
  kinds: TrackerKind[]
  labels: {
    button: string
    title: string
    body: string
    tracker: string
    token: string
    tokenInfoLabel: string
    site: string
    siteHint: string
    email: string
    emailHint: string
    issueType: string
    issueTypeHint: string
    name: string
    nameHint: string
    submit: string
    cancel: string
  }
  variant?: 'default' | 'outline'
}) {
  const [open, setOpen] = useState(false)
  const [id, setId] = useState(kinds[0]?.id ?? '')
  const kind = kinds.find((k) => k.id === id) ?? kinds[0]
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <ListTodoIcon data-icon="inline-start" aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <ActionForm action={connectTrackerAction} onDone={() => setOpen(false)}>
          <Field label={labels.tracker}>
            <NativeSelect
              name="tracker"
              value={id}
              onChange={(event) => setId(event.currentTarget.value)}
            >
              {kinds.map((k) => (
                <NativeSelectOption key={k.id} value={k.id}>
                  {k.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          {id === 'jira' && (
            <Field label={labels.site} hint={labels.siteHint}>
              <Input
                name="site"
                type="url"
                inputMode="url"
                placeholder="https://acme.atlassian.net"
                required
              />
            </Field>
          )}
          <Field label={kind?.place ?? ''}>
            <Input
              key={id}
              name="place"
              placeholder={kind?.placeExample}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </Field>
          {id === 'jira' && (
            <>
              <Field label={labels.email} hint={labels.emailHint}>
                <Input name="email" type="email" autoComplete="off" required />
              </Field>
              <Field label={labels.issueType} hint={labels.issueTypeHint}>
                <Input name="issueType" defaultValue="Bug" autoComplete="off" />
              </Field>
            </>
          )}
          <Field
            label={labels.token}
            info={{ label: labels.tokenInfoLabel, title: labels.token, body: kind?.tokenHelp }}
          >
            <Input name="token" type="password" autoComplete="off" spellCheck={false} required />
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

export function RemoveTrackerDialog({
  connection,
  labels,
}: {
  connection: string
  labels: { trigger: string; title: string; body: string; cancel: string; confirm: string }
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={labels.trigger}
          className="text-destructive hover:text-destructive"
        >
          <Trash2Icon aria-hidden />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={removeTrackerAction} className="flex flex-col gap-3">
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

/**
 * "Open issue": the title and text Octadash wrote, both editable, sent to the
 * tracker picked. Without a tracker, says where to connect one.
 */
export function OpenIssueDialog({
  subject,
  subjectId,
  path,
  trackers,
  draft,
  connectHref,
  labels,
}: {
  subject: 'issue' | 'emergency'
  subjectId: string
  /** The page to refresh after, so its list of opened issues shows the new one. */
  path: string
  trackers: { id: string; label: string }[]
  draft: { title: string; body: string }
  /** Settings › Integrations, for managers; null for members. */
  connectHref: string | null
  labels: {
    button: string
    title: string
    body: string
    tracker: string
    issueTitle: string
    issueBody: string
    issueBodyHint: string
    none: string
    noneMember: string
    connect: string
    submit: string
    cancel: string
  }
}) {
  const [open, setOpen] = useState(false)
  // A viewer only reads: no button that writes somewhere else.
  if (!useCanAct()) return null
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <ListTodoIcon data-icon="inline-start" aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        {trackers.length === 0 ? (
          <div className="flex flex-col items-start gap-3 text-sm">
            <p>{connectHref ? labels.none : labels.noneMember}</p>
            {connectHref && (
              <Button asChild variant="outline">
                <a href={connectHref}>
                  {labels.connect}
                  <ExternalLinkIcon data-icon="inline-end" aria-hidden />
                </a>
              </Button>
            )}
          </div>
        ) : (
          <ActionForm action={openExternalIssueAction} onDone={() => setOpen(false)}>
            <input type="hidden" name="subject" value={subject} />
            <input type="hidden" name="subjectId" value={subjectId} />
            <input type="hidden" name="path" value={path} />
            <Field label={labels.tracker}>
              <NativeSelect name="connection" defaultValue={trackers[0]?.id}>
                {trackers.map((t) => (
                  <NativeSelectOption key={t.id} value={t.id}>
                    {t.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field label={labels.issueTitle}>
              <Input name="title" defaultValue={draft.title} maxLength={250} required />
            </Field>
            <Field label={labels.issueBody} hint={labels.issueBodyHint}>
              <Textarea
                name="body"
                defaultValue={draft.body}
                rows={12}
                className="font-mono text-xs"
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
        )}
      </DialogContent>
    </Dialog>
  )
}
