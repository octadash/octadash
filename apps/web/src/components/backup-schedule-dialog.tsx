'use client'

import { CalendarClockIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { saveBackupScheduleAction } from '@/actions/backups'
import { ActionForm } from './action-form'
import { Field } from './field'
import { FormNotice } from './form-notice'
import { SubmitButton } from './submit-button'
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

/**
 * Settings › File storage › Backups: turns the worker's daily backup on, at a
 * time in the organization's time zone, checked right after when asked; or
 * changes or turns it off.
 */
export function BackupScheduleDialog({
  schedule,
  timeZone,
}: {
  schedule: { time: string; verify: boolean } | null
  /** The organization's: where the time is read. */
  timeZone: string
}) {
  const t = useTranslations('storage.backups.schedule')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={schedule ? 'outline' : 'default'} size="sm">
          <CalendarClockIcon />
          {schedule ? t('change') : t('turnOn')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={saveBackupScheduleAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-4"
        >
          <Field label={t('time')} hint={t('timeHint', { zone: timeZone })}>
            <Input
              name="time"
              type="time"
              step={60}
              required
              defaultValue={schedule?.time ?? '03:00'}
              className="w-32"
            />
          </Field>
          <div className="flex items-start gap-2">
            <Checkbox
              id="backup-verify"
              name="verify"
              defaultChecked={schedule?.verify ?? true}
              className="mt-0.5"
            />
            <Label htmlFor="backup-verify" className="flex flex-col items-start gap-0.5">
              <span>{t('verify')}</span>
              <span className="text-xs font-normal text-muted-foreground">{t('verifyHint')}</span>
            </Label>
          </div>
          <FormNotice />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {schedule ? (
              <SubmitButton variant="ghost" name="intent" value="off" className="sm:mr-auto">
                {t('turnOff')}
              </SubmitButton>
            ) : (
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {t('cancel')}
                </Button>
              </DialogClose>
            )}
            <SubmitButton name="intent" value="save">
              {t('save')}
            </SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
