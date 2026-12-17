'use client'

import { PencilIcon, PlusIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState, useTransition } from 'react'
import { deleteGoalAction, saveGoalAction } from '@/actions/traffic-goals'
import { useCanAct } from '@/components/can-act'
import { ActionForm } from './action-form'
import { Field } from './field'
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

export interface GoalValue {
  id?: string
  slug: string
  name: string
  kind: 'page' | 'event'
  match: string
}

/**
 * "New goal" and "Edit" on a goal: a name, a page (with `*` for any part) or
 * an event, offered from the product's pages and events.
 */
function GoalDialogForm({
  goal,
  pages,
  events,
}: {
  goal: GoalValue
  /** The product's top pages, offered as you type. */
  pages: string[]
  /** The product's events, offered as you type. */
  events: string[]
}) {
  const t = useTranslations('traffic.goals')
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState(goal.kind)
  const [deleting, startTransition] = useTransition()
  const listId = useId()
  const editing = Boolean(goal.id)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {editing ? (
          <Button variant="ghost" size="icon-sm" aria-label={t('edit', { name: goal.name })}>
            <PencilIcon aria-hidden />
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('new')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? t('editTitle') : t('newTitle')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveGoalAction} onDone={() => setOpen(false)}>
          {goal.id && <input type="hidden" name="id" value={goal.id} />}
          <input type="hidden" name="slug" value={goal.slug} />
          <Field label={t('name')}>
            <Input
              name="name"
              required
              maxLength={80}
              defaultValue={goal.name}
              placeholder={t('namePlaceholder')}
            />
          </Field>
          <Field
            label={t('kind')}
            info={{ label: t('kindInfoLabel'), title: t('kind'), body: t('kindInfo') }}
          >
            <NativeSelect
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as GoalValue['kind'])}
              className="w-full"
            >
              <NativeSelectOption value="page">{t('kinds.page')}</NativeSelectOption>
              <NativeSelectOption value="event">{t('kinds.event')}</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field
            label={kind === 'page' ? t('page') : t('event')}
            hint={kind === 'page' ? t('pageHint') : t('eventHint')}
          >
            <Input
              name="match"
              required
              maxLength={300}
              list={listId}
              defaultValue={goal.match}
              placeholder={kind === 'page' ? '/thanks' : 'signed_up'}
              className="font-mono"
            />
          </Field>
          <datalist id={listId}>
            {(kind === 'page' ? pages : events).map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
          <div className="flex flex-wrap justify-end gap-2">
            {goal.id && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={deleting}
                onClick={() =>
                  startTransition(async () => {
                    const data = new FormData()
                    data.set('slug', goal.slug)
                    data.set('id', goal.id ?? '')
                    await deleteGoalAction(data)
                    setOpen(false)
                  })
                }
              >
                {t('delete')}
              </Button>
            )}
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {t('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{editing ? t('save') : t('create')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** GoalDialog, only for people who may act: a viewer sees nothing here. */
export function GoalDialog(props: Parameters<typeof GoalDialogForm>[0]) {
  return useCanAct() ? <GoalDialogForm {...props} /> : null
}
