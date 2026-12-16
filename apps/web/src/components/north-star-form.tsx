'use client'

import { useTranslations } from 'next-intl'
import { useId } from 'react'
import { saveNorthStarAction } from '@/actions/usage'
import { ActionForm } from './action-form'
import { SubmitButton } from './submit-button'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * "North Star" on Set up Product usage: the one event that says the product
 * delivers value, counted per week as people who did it or as times. Product
 * usage shows it on top, week by week.
 */
export function NorthStarForm({
  slug,
  events,
  current,
  measure,
  canEdit,
}: {
  slug: string
  events: string[]
  current: string | null
  measure: 'people' | 'count'
  canEdit: boolean
}) {
  const t = useTranslations('usageSetup.northStar')
  const id = useId()
  const options = current && !events.includes(current) ? [current, ...events] : events
  if (!canEdit)
    return (
      <p className="text-sm text-muted-foreground">
        {current ? t(`current.${measure}`, { event: current }) : t('none')}
      </p>
    )
  return (
    <ActionForm action={saveNorthStarAction} doneMessage={t('saved')}>
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-event`}>{t('event')}</Label>
          <NativeSelect id={`${id}-event`} name="event" defaultValue={current ?? ''}>
            <NativeSelectOption value="">{t('noEvent')}</NativeSelectOption>
            {options.map((e) => (
              <NativeSelectOption key={e} value={e}>
                {e}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-measure`}>{t('measure')}</Label>
          <NativeSelect id={`${id}-measure`} name="measure" defaultValue={measure}>
            <NativeSelectOption value="people">{t('measures.people')}</NativeSelectOption>
            <NativeSelectOption value="count">{t('measures.count')}</NativeSelectOption>
          </NativeSelect>
        </div>
        <SubmitButton>{t('save')}</SubmitButton>
      </div>
    </ActionForm>
  )
}
