'use client'

import { useTranslations } from 'next-intl'
import { useId } from 'react'
import { saveActivationAction } from '@/actions/usage'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * "What counts as activation" on Set up Product usage: the event that means
 * someone got value, and the days without any event that make a person
 * inactive. Activation and lifecycle, and the "People going inactive"
 * signal, read them.
 */
export function ActivationForm({
  slug,
  events,
  current,
  inactiveDays,
  canEdit,
}: {
  slug: string
  events: string[]
  current: string | null
  inactiveDays: number
  canEdit: boolean
}) {
  const t = useTranslations('usageSetup.activation')
  const id = useId()
  const options = current && !events.includes(current) ? [current, ...events] : events
  if (!canEdit)
    return (
      <p className="text-sm text-muted-foreground">
        {current
          ? t('current', { event: current, days: inactiveDays })
          : t('none', { days: inactiveDays })}
      </p>
    )
  return (
    <ActionForm action={saveActivationAction} doneMessage={t('saved')}>
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>{t('label')}</Label>
        <NativeSelect id={id} name="event" defaultValue={current ?? ''}>
          <NativeSelectOption value="">{t('noEvent')}</NativeSelectOption>
          {options.map((e) => (
            <NativeSelectOption key={e} value={e}>
              {e}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <Field label={t('new')} hint={t('newHint')}>
        <Input name="new" maxLength={200} placeholder="project_created" className="font-mono" />
      </Field>
      <Field label={t('days')} hint={t('daysHint')}>
        <Input
          name="days"
          type="number"
          min={1}
          max={90}
          defaultValue={inactiveDays}
          required
          className="w-28"
        />
      </Field>
      <SubmitButton className="self-start">{t('save')}</SubmitButton>
    </ActionForm>
  )
}
