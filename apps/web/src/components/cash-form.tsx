'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { saveCashBalanceAction } from '@/actions/expenses'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Input } from './ui/input'
import { useUrlDialogClose } from './url-dialog'

/**
 * Cash: what the organization has in the bank and at the gateways, typed in
 * by hand (Octadash reads no bank), so Result can say how long it lasts.
 */
export function CashForm({
  currency,
  amount,
  today,
}: {
  currency: string
  /** The last one typed, as text; empty without one. */
  amount: string
  /** "2026-12-16" in the organization's time zone. */
  today: string
}) {
  const t = useTranslations('result.cash')
  const closeDialog = useUrlDialogClose()
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const close = () => {
    if (closeDialog) return closeDialog({ refresh: true })
    const next = new URLSearchParams(params.toString())
    next.delete('dialog')
    const query = next.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
    router.refresh()
  }
  return (
    <ActionForm action={saveCashBalanceAction} onDone={close}>
      <Field label={t('amount', { currency })} hint={t('amountHint')}>
        <Input
          name="amount"
          inputMode="decimal"
          required
          defaultValue={amount}
          className="w-44 text-right tabular-nums"
        />
      </Field>
      <Field label={t('onDay')} hint={t('onDayHint')}>
        <Input
          name="onDay"
          type="date"
          required
          defaultValue={today}
          max={today}
          className="w-44"
        />
      </Field>
      <SubmitButton>{t('save')}</SubmitButton>
    </ActionForm>
  )
}
