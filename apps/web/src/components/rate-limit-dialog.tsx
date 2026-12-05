'use client'

import { GaugeIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { setSourceRateLimitAction } from '@/actions/ingest-limits'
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
import { Input } from './ui/input'

/** Settings › Usage and limits: one source's own rate, or back to the install's default. */
export function RateLimitDialog({
  source,
  name,
  current,
  defaultRate,
}: {
  source: string
  name: string
  current: number | null
  defaultRate: number | null
}) {
  const t = useTranslations('ingestLimits.rateDialog')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={t('triggerLabel', { name })}>
          <GaugeIcon aria-hidden />
          {t('trigger')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title', { name })}</DialogTitle>
          <DialogDescription>
            {defaultRate === null
              ? t('bodyUnknown')
              : defaultRate === 0
                ? t('bodyNoDefault')
                : t('body', { rate: defaultRate })}
          </DialogDescription>
        </DialogHeader>
        <ActionForm action={setSourceRateLimitAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="source" value={source} />
          <Field label={t('label')} hint={t('hint')}>
            <Input
              name="limit"
              inputMode="numeric"
              pattern="[0-9]*"
              defaultValue={current ?? ''}
              placeholder={defaultRate ? String(defaultRate) : ''}
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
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
