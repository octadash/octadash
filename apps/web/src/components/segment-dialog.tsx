'use client'

import type { SegmentRule } from '@octadash/db'
import { PencilIcon, PlusIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState, useTransition } from 'react'
import { deleteSegmentAction, saveSegmentAction } from '@/actions/usage'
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

export interface SegmentValue {
  id: string
  name: string
  rule: SegmentRule
}

/**
 * "New segment" and "Edit": a name and one rule. By behavior (did an event
 * some times in the last days, or did not) or by a property of the person's
 * profile, which needs person profiles on.
 */
function SegmentDialogForm({
  slug,
  events,
  profiles,
  segment,
}: {
  slug: string
  /** Event names seen lately, offered as suggestions. */
  events: string[]
  /** Whether the product keeps person profiles: property rules need them. */
  profiles: boolean
  segment?: SegmentValue
}) {
  const t = useTranslations('segments')
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<SegmentRule['kind']>(segment?.rule.kind ?? 'did')
  const [op, setOp] = useState(segment?.rule.kind === 'property' ? segment.rule.op : 'is')
  const [deleting, startTransition] = useTransition()
  const rule = segment?.rule
  const behavior = rule && rule.kind !== 'property' ? rule : null
  const property = rule?.kind === 'property' ? rule : null
  const listId = `segment-events-${segment?.id ?? 'new'}`
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {segment ? (
          <Button variant="ghost" size="icon-sm" aria-label={t('edit', { name: segment.name })}>
            <PencilIcon aria-hidden />
          </Button>
        ) : (
          <Button size="sm">
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('new')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{segment ? t('editTitle') : t('newTitle')}</DialogTitle>
          <DialogDescription>{t('dialogIntro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveSegmentAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="slug" value={slug} />
          {segment && <input type="hidden" name="id" value={segment.id} />}
          <Field label={t('name')}>
            <Input
              name="name"
              required
              maxLength={80}
              defaultValue={segment?.name}
              placeholder={t('namePlaceholder')}
            />
          </Field>
          <Field label={t('kind')}>
            <NativeSelect
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as SegmentRule['kind'])}
              className="w-full"
            >
              <NativeSelectOption value="did">{t('kinds.did')}</NativeSelectOption>
              <NativeSelectOption value="did_not">{t('kinds.did_not')}</NativeSelectOption>
              <NativeSelectOption value="property" disabled={!profiles}>
                {profiles ? t('kinds.property') : t('kinds.propertyOff')}
              </NativeSelectOption>
            </NativeSelect>
          </Field>
          {kind !== 'property' ? (
            <>
              <Field label={t('event')} hint={t('eventHint')}>
                <Input
                  name="event"
                  required
                  maxLength={200}
                  list={listId}
                  defaultValue={behavior?.event}
                  placeholder="report_exported"
                  className="font-mono"
                />
              </Field>
              <datalist id={listId}>
                {events.map((e) => (
                  <option key={e} value={e} />
                ))}
              </datalist>
              <div className="flex flex-wrap gap-4">
                {kind === 'did' && (
                  <Field label={t('times')} hint={t('timesHint')}>
                    <Input
                      name="times"
                      type="number"
                      min={1}
                      max={10000}
                      required
                      defaultValue={behavior?.kind === 'did' ? behavior.times : 1}
                      className="w-24"
                    />
                  </Field>
                )}
                <Field label={t('days')} hint={t('daysHint')}>
                  <Input
                    name="days"
                    type="number"
                    min={1}
                    max={180}
                    required
                    defaultValue={behavior?.days ?? 30}
                    className="w-24"
                  />
                </Field>
              </div>
            </>
          ) : (
            <>
              <Field label={t('property')} hint={t('propertyHint')}>
                <Input
                  name="property"
                  required
                  maxLength={200}
                  defaultValue={property?.property}
                  placeholder="plan"
                  className="font-mono"
                />
              </Field>
              <Field label={t('op')}>
                <NativeSelect
                  name="op"
                  value={op}
                  onChange={(e) => setOp(e.target.value as typeof op)}
                  className="w-full"
                >
                  <NativeSelectOption value="is">{t('ops.is')}</NativeSelectOption>
                  <NativeSelectOption value="contains">{t('ops.contains')}</NativeSelectOption>
                  <NativeSelectOption value="set">{t('ops.set')}</NativeSelectOption>
                </NativeSelect>
              </Field>
              {op !== 'set' && (
                <Field label={t('value')}>
                  <Input
                    name="value"
                    required
                    maxLength={200}
                    defaultValue={property?.value}
                    placeholder="pro"
                  />
                </Field>
              )}
            </>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {segment && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={deleting}
                onClick={() =>
                  startTransition(async () => {
                    const data = new FormData()
                    data.set('slug', slug)
                    data.set('id', segment.id)
                    await deleteSegmentAction(data)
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
            <SubmitButton>{segment ? t('save') : t('create')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** SegmentDialog, only for people who may act: a viewer sees nothing here. */
export function SegmentDialog(props: Parameters<typeof SegmentDialogForm>[0]) {
  const canAct = useCanAct()
  return canAct ? <SegmentDialogForm {...props} /> : null
}
