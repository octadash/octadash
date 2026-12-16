'use client'

import { KeyRoundIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'
import { setLoginEventAction } from '@/actions/security'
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
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * "Choose the event" of Failed logins on Security: the event a product sends
 * when a login fails, from the names it sent that look like one, or typed.
 * Octadash never picks it by itself.
 */
export function LoginEventDialog({
  projectId,
  product,
  current,
  candidates,
  path,
}: {
  projectId: string
  product: string
  current: string | null
  candidates: string[]
  path: string
}) {
  const t = useTranslations('security.logins')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  const id = useId()
  const options = current && !candidates.includes(current) ? [current, ...candidates] : candidates
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <KeyRoundIcon data-icon="inline-start" aria-hidden />
          {current ? t('change') : t('choose')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('dialogTitle', { product })}</DialogTitle>
          <DialogDescription>{t('dialogBody')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={setLoginEventAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="path" value={path} />
          {options.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={id}>{t('seen')}</Label>
              <NativeSelect id={id} name="event" defaultValue={current ?? options[0]}>
                {options.map((e) => (
                  <NativeSelectOption key={e} value={e}>
                    {e}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('noneSeen')}</p>
          )}
          <Field label={t('typed')} hint={t('typedHint')}>
            <Input name="new" maxLength={200} placeholder="login_failed" className="font-mono" />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {current && (
              <SubmitButton variant="ghost" name="clear" value="1" className="sm:mr-auto">
                {t('stop')}
              </SubmitButton>
            )}
            <DialogClose asChild>
              <Button variant="outline">{tc('cancel')}</Button>
            </DialogClose>
            <SubmitButton>{t('save')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
