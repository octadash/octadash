'use client'

import { useId, useState } from 'react'
import { requireTwoStepAction } from '@/actions/two-step'
import { ActionForm } from './action-form'
import { SubmitButton } from './submit-button'
import { Label } from './ui/label'
import { Switch } from './ui/switch'

/** The owner's switch for "Require two-step sign-in", saved with a button. */
export function TwoStepRequired({
  required,
  labels,
}: {
  required: boolean
  labels: { label: string; save: string; saved: string }
}) {
  const id = useId()
  const [on, setOn] = useState(required)
  return (
    <ActionForm action={requireTwoStepAction} doneMessage={labels.saved}>
      <div className="flex items-center gap-3">
        <Switch id={id} name="required" checked={on} onCheckedChange={setOn} />
        <Label htmlFor={id}>{labels.label}</Label>
      </div>
      <SubmitButton className="self-start">{labels.save}</SubmitButton>
    </ActionForm>
  )
}
