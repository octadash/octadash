'use client'

import { PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { startTransition, useState } from 'react'
import { deleteActionFormAction, saveActionFormAction } from '@/actions/emergency-actions'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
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
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Textarea } from './ui/textarea'

export interface ActionRow {
  id: string
  name: string
  note: string
  method: 'POST' | 'PUT' | 'GET'
  url: string
  headerName: string | null
  hasSecret: boolean
  body: string | null
}

/**
 * Product settings › Actions on an emergency: the list, "New action" and
 * editing in a dialog. Owners and admins change them; everyone else reads.
 */
export function EmergencyActionsSettings({
  slug,
  actions,
  manager,
}: {
  slug: string
  actions: ActionRow[]
  manager: boolean
}) {
  const t = useTranslations('emergencyActions.settings')
  return (
    <div className="flex flex-col gap-3">
      {actions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {actions.map((action) => (
            <li
              key={action.id}
              className="flex flex-wrap items-center gap-3 py-2.5 first:pt-0 last:pb-0"
            >
              <div className="flex min-w-48 flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">{action.name}</span>
                <span className="font-mono text-xs break-all text-muted-foreground">
                  {action.method} {hostAndPath(action.url)}
                </span>
                {action.note && (
                  <span className="text-xs text-muted-foreground">{action.note}</span>
                )}
              </div>
              {manager && (
                <div className="flex gap-1">
                  <ActionDialog slug={slug} action={action} />
                  <DeleteAction action={action} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {manager && (
        <div>
          <ActionDialog slug={slug} />
        </div>
      )}
    </div>
  )
}

/** "host/path" of an address: enough to recognize it, no query string. */
export function hostAndPath(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
  } catch {
    return url
  }
}

function ActionDialog({ slug, action }: { slug: string; action?: ActionRow }) {
  const t = useTranslations('emergencyActions.settings')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  const [method, setMethod] = useState<string>(action?.method ?? 'POST')
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {action ? (
          <Button variant="ghost" size="sm" aria-label={t('editLabel', { name: action.name })}>
            <PencilIcon aria-hidden />
            {t('edit')}
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <PlusIcon aria-hidden />
            {t('add')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {action ? t('editTitle', { name: action.name }) : t('addTitle')}
          </DialogTitle>
          <DialogDescription>{t('dialogBody')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveActionFormAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="slug" value={slug} />
          {action && <input type="hidden" name="id" value={action.id} />}
          <Field label={t('name')} hint={t('nameHint')}>
            <Input name="name" defaultValue={action?.name ?? ''} maxLength={80} required />
          </Field>
          <Field label={t('note')} hint={t('noteHint')}>
            <Textarea name="note" defaultValue={action?.note ?? ''} maxLength={500} rows={2} />
          </Field>
          <div className="flex flex-wrap items-start gap-3">
            <Field label={t('method')} className="w-28">
              <NativeSelect
                name="method"
                value={method}
                onChange={(event) => setMethod(event.target.value)}
              >
                <NativeSelectOption value="POST">POST</NativeSelectOption>
                <NativeSelectOption value="PUT">PUT</NativeSelectOption>
                <NativeSelectOption value="GET">GET</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field label={t('url')} hint={t('urlHint')} className="min-w-60 flex-1">
              <Input
                name="url"
                defaultValue={action?.url ?? ''}
                placeholder="https://coolify.example.com/api/v1/applications/…/restart"
                inputMode="url"
                autoComplete="off"
                required
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-start gap-3">
            <Field label={t('headerName')} className="w-44">
              <Input
                name="headerName"
                defaultValue={action?.headerName ?? 'Authorization'}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field
              label={t('headerValue')}
              hint={action?.hasSecret ? t('headerKept') : t('headerHint')}
              className="min-w-60 flex-1"
            >
              <Input
                name="headerValue"
                type="password"
                autoComplete="off"
                placeholder={action?.hasSecret ? '••••••••' : 'Bearer …'}
              />
            </Field>
          </div>
          {action?.hasSecret && <RemoveSecret label={t('removeSecret')} />}
          {method !== 'GET' && (
            <Field label={t('body')} hint={t('bodyHint')}>
              <Textarea
                name="body"
                defaultValue={action?.body ?? ''}
                rows={3}
                className="font-mono"
                spellCheck={false}
              />
            </Field>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{action ? t('save') : t('create')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

function RemoveSecret({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox id="remove-secret" name="removeSecret" value="1" />
      <label htmlFor="remove-secret" className="text-sm">
        {label}
      </label>
    </div>
  )
}

function DeleteAction({ action }: { action: ActionRow }) {
  const t = useTranslations('emergencyActions.settings')
  const tc = useTranslations('common')
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={t('deleteLabel', { name: action.name })}>
          <Trash2Icon aria-hidden />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('deleteTitle', { name: action.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('deleteBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tc('cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              const form = new FormData()
              form.set('id', action.id)
              startTransition(() => deleteActionFormAction(form))
            }}
          >
            {t('delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
