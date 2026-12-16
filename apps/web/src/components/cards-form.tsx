'use client'

import { Trash2Icon } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { deleteCardAction, saveCardAction } from '@/actions/expenses'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Input } from './ui/input'

/**
 * Cards on the Expenses page: the credit cards the organization pays with,
 * each with the day its bill closes and the day it is due, and a form to add
 * one. Stays open after adding, so several go in at once.
 */
export function CardsForm({
  cards,
}: {
  cards: { id: string; name: string; closingDay: number; dueDay: number }[]
}) {
  const t = useTranslations('expenses.cards')
  const router = useRouter()
  // A new key clears the form after a card is added.
  const [round, setRound] = useState(0)
  return (
    <div className="flex flex-col gap-5">
      {cards.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {cards.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{c.name}</span>
                <span className="text-xs text-muted-foreground">
                  {t('days', { closing: c.closingDay, due: c.dueDay })}
                </span>
              </span>
              <ActionForm
                action={deleteCardAction}
                onDone={() => router.refresh()}
                className="flex flex-col items-end gap-1"
              >
                <input type="hidden" name="id" value={c.id} />
                <input type="hidden" name="name" value={c.name} />
                <SubmitButton
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('remove', { name: c.name })}
                >
                  <Trash2Icon aria-hidden />
                </SubmitButton>
              </ActionForm>
            </li>
          ))}
        </ul>
      )}
      <ActionForm
        key={round}
        action={saveCardAction}
        onDone={() => {
          setRound((n) => n + 1)
          router.refresh()
        }}
      >
        <Field label={t('name')}>
          <Input name="name" required maxLength={60} placeholder={t('namePlaceholder')} />
        </Field>
        <div className="flex flex-wrap gap-3">
          <Field label={t('closingDay')} hint={t('closingHint')}>
            <Input
              name="closingDay"
              type="number"
              required
              min={1}
              max={31}
              inputMode="numeric"
              className="w-24 tabular-nums"
            />
          </Field>
          <Field label={t('dueDay')}>
            <Input
              name="dueDay"
              type="number"
              required
              min={1}
              max={31}
              inputMode="numeric"
              className="w-24 tabular-nums"
            />
          </Field>
        </div>
        <SubmitButton className="self-start">{t('add')}</SubmitButton>
      </ActionForm>
    </div>
  )
}
