'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { saveTaxRatesAction } from '@/actions/expenses'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Input } from './ui/input'
import { useUrlDialogClose } from './url-dialog'

/**
 * Tax: the percent of revenue the organization pays, and a product's own
 * when it differs (a product sold through Paddle or an app store: 0). Used
 * as an estimate until the tax paid for the month is typed in as an expense.
 */
export function TaxRatesForm({
  organization,
  products,
}: {
  /** Percent as typed; empty without one. */
  organization: string
  products: { id: string; name: string; percent: string }[]
}) {
  const t = useTranslations('result.tax')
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
    <ActionForm action={saveTaxRatesAction} onDone={close}>
      <Field label={t('organization')} hint={t('organizationHint')}>
        <span className="flex items-center gap-1">
          <Input
            name="rate:org"
            inputMode="decimal"
            defaultValue={organization}
            className="w-24 text-right tabular-nums"
          />
          <span aria-hidden className="text-sm text-muted-foreground">
            %
          </span>
        </span>
      </Field>
      {products.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-medium">{t('products')}</legend>
          <p className="text-xs text-muted-foreground">{t('productsHint')}</p>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {products.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <label htmlFor={`rate-${p.id}`} className="truncate text-sm font-medium">
                  {p.name}
                </label>
                <span className="flex items-center gap-1">
                  <Input
                    id={`rate-${p.id}`}
                    name={`rate:${p.id}`}
                    inputMode="decimal"
                    defaultValue={p.percent}
                    placeholder={organization || '–'}
                    className="w-20 text-right tabular-nums"
                  />
                  <span aria-hidden className="text-sm text-muted-foreground">
                    %
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <p className="text-xs text-muted-foreground">{t('note')}</p>
      <SubmitButton>{t('save')}</SubmitButton>
    </ActionForm>
  )
}
