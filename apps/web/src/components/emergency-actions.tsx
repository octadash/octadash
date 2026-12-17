'use client'

import { PlayIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { startTransition, useActionState, useState } from 'react'
import { runActionFormAction } from '@/actions/emergency-actions'
import { hostAndPath } from './emergency-actions-settings'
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
import { Button } from './ui/button'
import { Spinner } from './ui/spinner'

export interface RunnableAction {
  id: string
  name: string
  note: string
  method: string
  url: string
}

/**
 * The emergency's safe actions: each one runs only after the person confirms,
 * and says what the address answered. Viewers see the list, not the buttons.
 */
export function EmergencyActions({
  incidentId,
  actions,
  canRun,
}: {
  incidentId: string
  actions: RunnableAction[]
  canRun: boolean
}) {
  return (
    <ul className="flex flex-col divide-y divide-border">
      {actions.map((action) => (
        <ActionLine key={action.id} incidentId={incidentId} action={action} canRun={canRun} />
      ))}
    </ul>
  )
}

function ActionLine({
  incidentId,
  action,
  canRun,
}: {
  incidentId: string
  action: RunnableAction
  canRun: boolean
}) {
  const t = useTranslations('emergencyActions')
  const tc = useTranslations('common')
  const [asking, setAsking] = useState(false)
  const [state, run, pending] = useActionState(runActionFormAction, undefined)
  return (
    <li className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-48 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium">{action.name}</span>
          {action.note && <span className="text-sm text-muted-foreground">{action.note}</span>}
        </div>
        {canRun && (
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            aria-busy={pending}
            onClick={() => setAsking(true)}
          >
            {pending ? <Spinner aria-hidden /> : <PlayIcon aria-hidden />}
            {pending ? t('running') : t('run')}
          </Button>
        )}
      </div>
      <p
        role="status"
        className={state ? (state.ok ? 'text-sm text-ok' : 'text-sm text-destructive') : 'sr-only'}
      >
        {state?.text ?? ''}
      </p>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('confirmTitle', { name: action.name })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('confirmBody', { method: action.method, address: hostAndPath(action.url) })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const form = new FormData()
                form.set('incident', incidentId)
                form.set('action', action.id)
                startTransition(() => run(form))
              }}
            >
              {t('confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  )
}
