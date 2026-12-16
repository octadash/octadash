'use client'

import { TargetIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { setSloAction } from '@/actions/sla'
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

/** Sets the availability target (SLO) of a product, or of one monitor with `monitor`. */
export function SloDialog({
  slug,
  monitor,
  name,
  current,
  inherited,
}: {
  slug: string
  monitor?: string
  /** What the target is for, shown in the title and the button's label. */
  name: string
  /** Its own target. */
  current: number | null
  /** A monitor without its own: the product's target it answers to. */
  inherited?: number | null
}) {
  const t = useTranslations('sla.dialog')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={t('open', { name })}>
          <TargetIcon data-icon="inline-start" aria-hidden />
          {current === null ? t('set') : t('change')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title', { name })}</DialogTitle>
          <DialogDescription>{monitor ? t('bodyMonitor') : t('bodyProduct')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={setSloAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="slug" value={slug} />
          {monitor && <input type="hidden" name="monitor" value={monitor} />}
          <Field
            label={t('label')}
            hint={
              monitor && current === null && inherited != null
                ? t('inherited', { target: inherited })
                : t('hint')
            }
            info={{ label: t('infoLabel'), body: t('info') }}
          >
            <Input
              name="target"
              inputMode="decimal"
              defaultValue={current ?? ''}
              placeholder="99.9"
              autoComplete="off"
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {current !== null && (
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
