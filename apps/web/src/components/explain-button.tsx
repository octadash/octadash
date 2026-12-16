'use client'

import { SparklesIcon } from 'lucide-react'
import { explainEmergencyAction } from '@/actions/ai'
import { ActionForm } from './action-form'
import { useCanAct } from './can-act'
import { SubmitButton } from './submit-button'

/** "Explain": asks the organization's AI about this emergency. Hidden from viewers. */
export function ExplainButton({ incidentId, label }: { incidentId: string; label: string }) {
  if (!useCanAct()) return null
  return (
    <ActionForm action={explainEmergencyAction} className="flex flex-col gap-2">
      <input type="hidden" name="incident" value={incidentId} />
      <SubmitButton variant="outline" className="self-start">
        <SparklesIcon aria-hidden />
        {label}
      </SubmitButton>
    </ActionForm>
  )
}
