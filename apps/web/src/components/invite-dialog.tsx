'use client'

import { PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { inviteAction } from '@/actions/invitations'
import { AccessFields, type AccessLabels } from './access-fields'
import { ActionForm } from './action-form'
import { Field } from './field'
import { FormNotice } from './form-notice'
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
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * Invite: email, role and, for a member or a viewer, which products they
 * see. Says whether the email went out through the email channel, or that
 * the link is to be copied from the list.
 */
export function InviteDialog({
  products,
  groups,
  labels,
}: {
  products: { id: string; name: string }[]
  groups: { id: string; name: string; count: number }[]
  labels: {
    trigger: string
    title: string
    intro: string
    email: string
    role: string
    roleHint: string
    admin: string
    member: string
    viewer: string
    access: AccessLabels
    send: string
    close: string
  }
}) {
  const [round, setRound] = useState(0)
  const [role, setRole] = useState('member')
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) return
        setRound((n) => n + 1)
        setRole('member')
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <PlusIcon />
          {labels.trigger}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.intro}</DialogDescription>
        </DialogHeader>
        <ActionForm key={round} action={inviteAction}>
          <Field label={labels.email}>
            <Input name="email" type="email" autoComplete="off" required />
          </Field>
          <Field label={labels.role} hint={labels.roleHint}>
            <NativeSelect
              name="role"
              value={role}
              onChange={(event) => setRole(event.target.value)}
            >
              <NativeSelectOption value="member">{labels.member}</NativeSelectOption>
              <NativeSelectOption value="viewer">{labels.viewer}</NativeSelectOption>
              <NativeSelectOption value="admin">{labels.admin}</NativeSelectOption>
            </NativeSelect>
          </Field>
          {role !== 'admin' && (
            <AccessFields
              products={products}
              groups={groups}
              value={{ projectIds: null, groupIds: [], areas: null }}
              labels={labels.access}
            />
          )}
          <FormNotice />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.close}
              </Button>
            </DialogClose>
            <SubmitButton>{labels.send}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
