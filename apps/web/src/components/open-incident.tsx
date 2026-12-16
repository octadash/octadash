'use client'

import { PlusIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'
import { openIncidentAction } from '@/actions/emergencies'
import { ActionForm } from './action-form'
import { useCanAct } from './can-act'
import { Field } from './field'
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
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'
import { Textarea } from './ui/textarea'

/**
 * "Open an incident": for what no check sees (a customer called, a partner is
 * down). One product, a title, what is going on, emergency or signal, and
 * whether the person takes it at once. On success the action opens its page.
 */
export function OpenIncidentDialog({
  products,
  variant = 'default',
}: {
  products: { id: string; name: string }[]
  variant?: 'default' | 'outline'
}) {
  const t = useTranslations('incidents.open')
  const tc = useTranslations('common')
  const base = useId()
  const [level, setLevel] = useState('emergency')
  // A viewer only reads.
  if (!useCanAct() || products.length === 0) return null
  const only = products.length === 1 ? products[0] : null
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant={variant}>
          <PlusIcon aria-hidden />
          {t('button')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={openIncidentAction} className="flex flex-col gap-4">
          {only ? (
            <input type="hidden" name="product" value={only.id} />
          ) : (
            <Field label={t('product')}>
              <NativeSelect name="product" required defaultValue="">
                <NativeSelectOption value="" disabled>
                  {t('pickProduct')}
                </NativeSelectOption>
                {products.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}
          <Field label={t('what')} hint={t('whatHint')}>
            <Input name="title" required maxLength={160} autoComplete="off" />
          </Field>
          <Field label={t('details')} hint={t('detailsHint')}>
            <Textarea name="description" maxLength={4000} rows={3} />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('level')}</legend>
            <input type="hidden" name="level" value={level} />
            <RadioGroup value={level} onValueChange={setLevel} className="flex flex-col gap-2">
              {(['emergency', 'signal'] as const).map((id) => (
                <label
                  key={id}
                  htmlFor={`${base}-${id}`}
                  className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm has-[[data-state=checked]]:border-brand"
                >
                  <RadioGroupItem id={`${base}-${id}`} value={id} className="mt-0.5" />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">{t(`levels.${id}`)}</span>
                    <span className="text-xs text-muted-foreground">{t(`levelsHint.${id}`)}</span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          </fieldset>
          <label htmlFor={`${base}-take`} className="flex items-start gap-2 text-sm">
            <Checkbox id={`${base}-take`} name="take" defaultChecked className="mt-0.5" />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">{t('take')}</span>
              <span className="text-xs text-muted-foreground">{t('takeHint')}</span>
            </span>
          </label>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{t('submit')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
