'use client'

import { PencilIcon, PlusIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState, useTransition } from 'react'
import { deleteUsagePriceAction, saveUsagePriceAction } from '@/actions/usage-prices'
import type { UsagePriceFormValue } from '@/lib/usage-prices'
import { ActionForm } from './action-form'
import { Field } from './field'
import { InfoTip } from './info-tip'
import { SubmitButton } from './submit-button'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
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
import { Label } from './ui/label'

/**
 * "New price" and "Edit" for the price and free tier of one provider's item:
 * what a unit costs, what the provider gives free each period, and which
 * products share the provider account. Nothing is filled in by Octadash: the
 * numbers come from the provider's price list.
 */
export function UsagePriceDialog({
  slug,
  product,
  projectId,
  products,
  providers,
  items,
  price,
}: {
  slug: string
  product: string
  projectId: string
  /** Every product of the organization, to choose the ones sharing the account. */
  products: { id: string; name: string }[]
  /** Providers and items the apps reported lately, offered as the person types. */
  providers: string[]
  items: string[]
  price?: UsagePriceFormValue & { name: string }
}) {
  const t = useTranslations('usagePrices')
  const f = useTranslations('usagePrices.form')
  const id = useId()
  const [open, setOpen] = useState(false)
  const [every, setEvery] = useState(price ? price.products.length === 0 : false)
  const [deleting, startTransition] = useTransition()
  const chosen = new Set(price ? price.products : [projectId])
  const info = (title: string, body: string) => ({ label: f('infoLabel'), title, body })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setEvery(price ? price.products.length === 0 : false)
      }}
    >
      <DialogTrigger asChild>
        {price ? (
          <Button variant="ghost" size="icon-sm" aria-label={t('edit', { name: price.name })}>
            <PencilIcon aria-hidden />
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('new')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{price ? f('editTitle') : f('title')}</DialogTitle>
          <DialogDescription>{f('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveUsagePriceAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="slug" value={slug} />
          {price && <input type="hidden" name="id" value={price.id} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={f('provider')} info={info(f('provider'), f('providerInfo'))}>
              <Input
                name="provider"
                required
                maxLength={100}
                list={`${id}-providers`}
                defaultValue={price?.provider}
                placeholder={f('providerPlaceholder')}
              />
            </Field>
            <Field label={f('item')} info={info(f('item'), f('itemInfo'))}>
              <Input
                name="item"
                maxLength={200}
                list={`${id}-items`}
                defaultValue={price?.item}
                placeholder={f('itemPlaceholder')}
              />
            </Field>
          </div>
          <datalist id={`${id}-providers`}>
            {providers.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          <datalist id={`${id}-items`}>
            {items.map((i) => (
              <option key={i} value={i} />
            ))}
          </datalist>

          <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
            <Field label={f('unitPrice')} info={info(f('unitPrice'), f('unitPriceInfo'))}>
              <Input
                name="unitPrice"
                inputMode="decimal"
                defaultValue={price?.unitPrice}
                placeholder="0.005"
                className="tabular-nums"
              />
            </Field>
            <Field label={f('currency')}>
              <Input
                name="currency"
                required
                maxLength={3}
                defaultValue={price?.currency ?? 'USD'}
                className="uppercase"
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={f('freeQuantity')} info={info(f('freeQuantity'), f('freeQuantityInfo'))}>
              <Input
                name="freeQuantity"
                inputMode="decimal"
                defaultValue={price?.freeQuantity}
                placeholder="1000"
                className="tabular-nums"
              />
            </Field>
            <Field label={f('freeAmount')} info={info(f('freeAmount'), f('freeAmountInfo'))}>
              <Input
                name="freeAmount"
                inputMode="decimal"
                defaultValue={price?.freeAmount}
                placeholder="0"
                className="tabular-nums"
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={f('resetDay')} info={info(f('resetDay'), f('resetDayInfo'))}>
              <Input
                name="resetDay"
                type="number"
                required
                min={1}
                max={28}
                defaultValue={price?.resetDay ?? 1}
              />
            </Field>
            <Field label={f('warn')} info={info(f('warn'), f('warnInfo'))}>
              <Input
                name="warn"
                type="number"
                required
                min={1}
                max={100}
                defaultValue={price?.warn ?? 80}
              />
            </Field>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 flex items-center gap-1 text-sm font-medium">
              {f('products')}
              <InfoTip label={f('infoLabel')} title={f('products')}>
                {f('productsInfo')}
              </InfoTip>
            </legend>
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${id}-every`}
                name="every"
                checked={every}
                onCheckedChange={(v) => setEvery(v === true)}
              />
              <Label htmlFor={`${id}-every`}>{f('allProducts')}</Label>
            </div>
            {!every && (
              <ul className="flex flex-col gap-2 pl-1">
                {products.map((p) => (
                  <li key={p.id} className="flex items-center gap-2">
                    <Checkbox
                      id={`${id}-${p.id}`}
                      name="products"
                      value={p.id}
                      defaultChecked={chosen.has(p.id)}
                    />
                    <Label htmlFor={`${id}-${p.id}`}>
                      {p.id === projectId ? f('thisProduct', { product }) : p.name}
                    </Label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <Field label={f('account')} info={info(f('account'), f('accountInfo'))}>
            <Input
              name="account"
              maxLength={80}
              defaultValue={price?.account}
              placeholder={f('accountPlaceholder')}
            />
          </Field>

          <p className="text-xs text-muted-foreground">{f('change')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            {price && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={deleting}
                onClick={() =>
                  startTransition(async () => {
                    const data = new FormData()
                    data.set('slug', slug)
                    data.set('id', price.id)
                    await deleteUsagePriceAction(data)
                    setOpen(false)
                  })
                }
              >
                {f('delete')}
              </Button>
            )}
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {f('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{f('save')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
