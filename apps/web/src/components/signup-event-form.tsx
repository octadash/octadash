'use client'

import { useTranslations } from 'next-intl'
import { useId } from 'react'
import { saveSignupEventAction } from '@/actions/usage'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * "Which event is your sign-up?" on Set up Product usage: the known names
 * (signed_up, signup...), one of the events seen, or a name not seen yet.
 * Sign-ups, retention and the Sign-ups dropped signal read it.
 */
export function SignupEventForm({
  slug,
  events,
  current,
  known,
  canEdit,
}: {
  slug: string
  events: string[]
  /** The product's own event, or null for the known names. */
  current: string | null
  known: string[]
  canEdit: boolean
}) {
  const t = useTranslations('usageSetup.signup')
  const id = useId()
  const options = current && !events.includes(current) ? [current, ...events] : events
  if (!canEdit)
    return (
      <p className="text-sm text-muted-foreground">
        {current ? t('currentOwn', { event: current }) : t('currentKnown')}
      </p>
    )
  return (
    <ActionForm action={saveSignupEventAction} doneMessage={t('saved')}>
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>{t('label')}</Label>
        <NativeSelect id={id} name="event" defaultValue={current ?? ''}>
          <NativeSelectOption value="">
            {t('known', { names: known.join(', ') })}
          </NativeSelectOption>
          {options.map((e) => (
            <NativeSelectOption key={e} value={e}>
              {e}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <Field label={t('new')} hint={t('newHint')}>
        <Input name="new" maxLength={200} placeholder="account_opened" className="font-mono" />
      </Field>
      <SubmitButton className="self-start">{t('save')}</SubmitButton>
    </ActionForm>
  )
}
