'use client'

import { useTranslations } from 'next-intl'
import { useEffect, useId, useState, useTransition } from 'react'
import { setClickCaptureAction } from '@/actions/usage'
import { InfoTip } from './info-tip'
import { Label } from './ui/label'
import { Switch } from './ui/switch'

/**
 * "Capture clicks" for one product, saved at once either way: off stops new
 * clicks and keeps those already counted.
 */
export function ClickCaptureSwitch({
  slug,
  on,
  disabled,
}: {
  slug: string
  on: boolean
  disabled: boolean
}) {
  const t = useTranslations('usageSetup.clicks')
  const id = useId()
  const [checked, setChecked] = useState(on)
  const [pending, startTransition] = useTransition()
  useEffect(() => setChecked(on), [on])
  const save = (value: boolean) => {
    setChecked(value)
    const form = new FormData()
    form.set('slug', slug)
    form.set('on', String(value))
    startTransition(() => setClickCaptureAction(form))
  }
  return (
    <div className="flex items-start gap-3">
      <Switch
        id={id}
        checked={checked}
        disabled={disabled || pending}
        aria-describedby={`${id}-body`}
        onCheckedChange={save}
      />
      <div className="flex flex-col gap-1">
        <span className="flex items-center gap-1">
          <Label htmlFor={id}>{t('switch')}</Label>
          <InfoTip label={t('infoLabel')} title={t('switch')}>
            {t('info')}
          </InfoTip>
        </span>
        <p id={`${id}-body`} className="text-xs text-muted-foreground">
          {t('switchBody')}
        </p>
      </div>
    </div>
  )
}
