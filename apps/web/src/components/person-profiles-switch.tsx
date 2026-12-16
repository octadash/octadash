'use client'

import { useTranslations } from 'next-intl'
import { useEffect, useId, useState, useTransition } from 'react'
import { setPersonProfilesAction } from '@/actions/usage'
import { InfoTip } from './info-tip'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog'
import { Label } from './ui/label'
import { Switch } from './ui/switch'

/**
 * "Keep person profiles" for one product. On is saved at once; off asks
 * first, since it deletes the profiles kept.
 */
export function PersonProfilesSwitch({
  slug,
  on,
  disabled,
}: {
  slug: string
  on: boolean
  disabled: boolean
}) {
  const t = useTranslations('usageSetup.people')
  const id = useId()
  const [checked, setChecked] = useState(on)
  const [asking, setAsking] = useState(false)
  const [pending, startTransition] = useTransition()
  useEffect(() => setChecked(on), [on])
  const save = (value: boolean) => {
    setChecked(value)
    const form = new FormData()
    form.set('slug', slug)
    form.set('on', String(value))
    startTransition(() => setPersonProfilesAction(form))
  }
  return (
    <div className="flex items-start gap-3">
      <Switch
        id={id}
        checked={checked}
        disabled={disabled || pending}
        aria-describedby={`${id}-body`}
        onCheckedChange={(value) => (value ? save(true) : setAsking(true))}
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
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('offTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('offBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('keep')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setAsking(false)
                save(false)
              }}
            >
              {t('turnOff')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
