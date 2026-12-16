'use client'

import { StickyNoteIcon, Trash2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState, useTransition } from 'react'
import { addChartNoteAction, deleteChartNoteAction } from '@/actions/chart-notes'
import { useCanAct } from '@/components/can-act'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Button } from './ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'
import { Input } from './ui/input'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * "Notes" next to the period of Product usage and Traffic: the notes of the
 * period ("launched the new plan") and a form for a new one. A note shows as
 * a dotted line on the charts of its product, or of every product.
 */
export function ChartNotesDialog({
  products,
  notes,
  timeZone,
  locale,
}: {
  /** The products of the page; with one, a note can still be for every product. */
  products: { id: string; name: string }[]
  notes: { id: string; at: string; text: string; product: string | null }[]
  timeZone: string
  locale: string
}) {
  const t = useTranslations('chartNotes')
  const canAct = useCanAct()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  })
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <StickyNoteIcon data-icon="inline-start" aria-hidden />
          {notes.length > 0 ? t('buttonCount', { count: notes.length }) : t('button')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        {notes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('none')}</p>
        ) : (
          <ul className="flex max-h-60 flex-col divide-y divide-border overflow-auto">
            {notes.map((n) => (
              <li key={n.id} className="flex items-start gap-2 py-2">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm break-words">{n.text}</span>
                  <span className="text-xs text-muted-foreground">
                    {when.format(new Date(n.at))} · {n.product ?? t('everyProduct')}
                  </span>
                </div>
                {canAct && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={pending}
                    aria-label={t('delete', { text: n.text })}
                    onClick={() =>
                      startTransition(async () => {
                        const data = new FormData()
                        data.set('id', n.id)
                        await deleteChartNoteAction(data)
                      })
                    }
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {canAct && (
          <ActionForm action={addChartNoteAction} doneMessage={t('added')}>
            <Field label={t('text')} hint={t('textHint')}>
              <Input name="text" required maxLength={140} placeholder={t('placeholder')} />
            </Field>
            <div className="flex flex-wrap gap-3">
              <Field label={t('at')} hint={t('atHint', { timeZone })}>
                <Input id={`${id}-at`} name="at" type="datetime-local" required />
              </Field>
              <Field label={t('product')}>
                <NativeSelect
                  name="product"
                  defaultValue={products.length === 1 ? products[0]?.id : ''}
                >
                  {products.map((p) => (
                    <NativeSelectOption key={p.id} value={p.id}>
                      {p.name}
                    </NativeSelectOption>
                  ))}
                  <NativeSelectOption value="">{t('everyProduct')}</NativeSelectOption>
                </NativeSelect>
              </Field>
            </div>
            <SubmitButton className="self-start">{t('add')}</SubmitButton>
          </ActionForm>
        )}
      </DialogContent>
    </Dialog>
  )
}
