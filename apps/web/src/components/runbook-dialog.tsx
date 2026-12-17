'use client'

import { NotebookPenIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { saveRunbookAction } from '@/actions/alerts'
import { ActionForm } from './action-form'
import { Field } from './field'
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
import { Textarea } from './ui/textarea'

/** Writes the organization's runbook for one kind of emergency. */
export function RunbookDialog({
  kind,
  title,
  current,
}: {
  kind: string
  /** The kind of emergency, as people read it: "Site or API down". */
  title: string
  current: string | null
}) {
  const t = useTranslations('alerts.runbooks')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <NotebookPenIcon data-icon="inline-start" aria-hidden />
          {current ? t('change') : t('write')}
          <span className="sr-only">{t('open', { name: title })}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('dialogTitle', { name: title })}</DialogTitle>
          <DialogDescription>{t('dialogBody')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveRunbookAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="kind" value={kind} />
          <Field label={t('label')} hint={t('hint')}>
            <Textarea
              name="runbook"
              defaultValue={current ?? ''}
              maxLength={4000}
              className="min-h-40"
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {current && (
              <SubmitButton variant="ghost" name="clear" value="1" className="sm:mr-auto">
                {t('remove')}
              </SubmitButton>
            )}
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{t('save')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
