'use client'

import { GitBranchIcon, Trash2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { addCodeHostAction, removeCodeHostAction } from '@/actions/security'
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

/**
 * "Connect GitHub" in Security › Repositories: a fine-grained token that only
 * reads code, on the repositories the person picks at GitHub.
 */
export function ConnectGitHubDialog({ path }: { path: string }) {
  const t = useTranslations('security.repos')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <GitBranchIcon data-icon="inline-start" aria-hidden />
          {t('connect')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('connectTitle')}</DialogTitle>
          <DialogDescription>{t('connectBody')}</DialogDescription>
        </DialogHeader>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>{t('step1')}</li>
          <li>{t('step2')}</li>
          <li>{t('step3')}</li>
        </ol>
        <ActionForm action={addCodeHostAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="path" value={path} />
          <Field label={t('token')} hint={t('tokenHint')}>
            <Input
              name="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              placeholder="github_pat_…"
              className="font-mono"
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button variant="outline">{tc('cancel')}</Button>
            </DialogClose>
            <SubmitButton>{t('connectSubmit')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** Removes a code host: its token and its repositories leave; their findings go on the next check. */
export function RemoveCodeHostDialog({
  id,
  name,
  path,
}: {
  id: string
  name: string
  path: string
}) {
  const t = useTranslations('security.repos')
  const tc = useTranslations('common')
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('remove', { name })}
          className="text-muted-foreground hover:text-destructive"
        >
          <Trash2Icon aria-hidden />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('removeTitle', { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('removeBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={removeCodeHostAction} className="flex flex-col gap-3">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="path" value={path} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{tc('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('removeConfirm')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
