'use client'

import type { ConnectionRule } from '@octadash/db'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'
import { cn } from '@/lib/utils'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { Label } from './ui/label'

/**
 * Which payments of a gateway account are this product's: All, By app (one
 * RevenueCat project with several apps), Only these products, By metadata,
 * By the customers the product names.
 */
export function MoneyRuleFields({
  gateway,
  product,
  products,
  apps = null,
  initial,
}: {
  gateway: { id: string; name: string; hasProducts: boolean; hasApps?: boolean }
  product: string
  /** The account's products after "Test key"; null when not read, so ids are typed. */
  products: { id: string; name: string }[] | null
  /** The account's apps (RevenueCat), read with its key; null when not read, so ids are typed. */
  apps?: { id: string; name: string }[] | null
  initial?: ConnectionRule
}) {
  const t = useTranslations('moneySetup.rule')
  const id = useId()
  // One key of a RevenueCat project serves several apps: By app is the rule
  // that keeps a product's new plans without touching it again.
  const [mode, setMode] = useState<ConnectionRule['mode']>(
    initial?.mode ?? (gateway.hasApps ? 'apps' : 'all'),
  )
  const values = initial && initial.mode !== 'all' ? initial.values : []
  const [picked, setPicked] = useState<string[]>(initial?.mode === 'products' ? values : [])
  const [pickedApps, setPickedApps] = useState<string[]>(initial?.mode === 'apps' ? values : [])
  const tag = gateway.id === 'asaas' || gateway.id === 'revenuecat' ? gateway.id : 'other'
  const choices: { mode: ConnectionRule['mode']; label: string; body: string }[] = [
    { mode: 'all', label: t('all', { gateway: gateway.name }), body: t('allBody', { product }) },
    ...(gateway.hasApps
      ? [
          {
            mode: 'apps' as const,
            label: t('apps', { gateway: gateway.name }),
            body: t('appsBody', { product }),
          },
        ]
      : []),
    ...(gateway.hasProducts
      ? [
          {
            mode: 'products' as const,
            label: t('products', { gateway: gateway.name }),
            body: t('productsBody'),
          },
        ]
      : []),
    { mode: 'metadata', label: t(`metadata.${tag}`), body: t(`metadataBody.${tag}`) },
    {
      mode: 'customers',
      label: t('customers', { product }),
      body: t('customersBody', { product, gateway: gateway.name }),
    },
  ]
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="sr-only">{t('legend', { product })}</legend>
      {choices.map((c) => (
        <div
          key={c.mode}
          className={cn(
            'flex flex-col gap-2 rounded-lg border p-3',
            mode === c.mode ? 'border-brand bg-brand/5' : 'border-border',
          )}
        >
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="radio"
              name="mode"
              value={c.mode}
              checked={mode === c.mode}
              onChange={() => setMode(c.mode)}
              aria-describedby={`${id}-${c.mode}`}
              className="mt-0.5 size-4 accent-brand"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{c.label}</span>
              <span id={`${id}-${c.mode}`} className="text-xs text-muted-foreground">
                {c.body}
              </span>
            </span>
          </label>
          {c.mode === 'apps' &&
            mode === 'apps' &&
            (apps && apps.length > 0 ? (
              <fieldset className="ml-7 flex flex-col gap-1.5">
                <legend className="mb-1 text-xs text-muted-foreground">
                  {t('appsFound', { picked: pickedApps.length, count: apps.length })}
                </legend>
                <div className="flex max-h-56 flex-col gap-1.5 overflow-auto">
                  {apps.map((a) => (
                    <div key={a.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`${id}-a-${a.id}`}
                        name="app"
                        value={a.id}
                        checked={pickedApps.includes(a.id)}
                        onCheckedChange={(on) =>
                          setPickedApps((list) =>
                            on ? [...list, a.id] : list.filter((v) => v !== a.id),
                          )
                        }
                      />
                      <Label htmlFor={`${id}-a-${a.id}`} className="font-normal">
                        {a.name}
                        <span className="font-mono text-xs text-muted-foreground">{a.id}</span>
                      </Label>
                    </div>
                  ))}
                </div>
              </fieldset>
            ) : (
              <div className="ml-7 flex flex-col gap-1">
                <Label htmlFor={`${id}-apps`} className="text-xs">
                  {t('appIds')}
                </Label>
                <Input
                  id={`${id}-apps`}
                  name="appIds"
                  defaultValue={initial?.mode === 'apps' ? values.join(', ') : ''}
                  placeholder="app1a2b3c4, app5d6e7f8"
                  aria-describedby={`${id}-apps-hint`}
                  className="font-mono text-xs md:text-xs"
                />
                <span id={`${id}-apps-hint`} className="text-xs text-muted-foreground">
                  {t('appIdsHint')}
                </span>
              </div>
            ))}
          {c.mode === 'products' &&
            mode === 'products' &&
            (products && products.length > 0 ? (
              <fieldset className="ml-7 flex flex-col gap-1.5">
                <legend className="mb-1 text-xs text-muted-foreground">
                  {t('found', { picked: picked.length, count: products.length })}
                </legend>
                <div className="flex max-h-56 flex-col gap-1.5 overflow-auto">
                  {products.map((p) => (
                    <div key={p.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`${id}-p-${p.id}`}
                        name="product"
                        value={p.id}
                        checked={picked.includes(p.id)}
                        onCheckedChange={(on) =>
                          setPicked((list) =>
                            on ? [...list, p.id] : list.filter((v) => v !== p.id),
                          )
                        }
                      />
                      <Label htmlFor={`${id}-p-${p.id}`} className="font-normal">
                        {p.name}
                        <span className="font-mono text-xs text-muted-foreground">{p.id}</span>
                      </Label>
                    </div>
                  ))}
                </div>
              </fieldset>
            ) : (
              <div className="ml-7 flex flex-col gap-1">
                <Label htmlFor={`${id}-ids`} className="text-xs">
                  {t('ids')}
                </Label>
                <Input
                  id={`${id}-ids`}
                  name="productIds"
                  defaultValue={initial?.mode === 'products' ? values.join(', ') : ''}
                  placeholder={
                    gateway.id === 'paddle'
                      ? 'pro_01h…, pro_01j…'
                      : gateway.id === 'revenuecat'
                        ? 'pro_monthly, credits_100'
                        : 'prod_P1…, prod_Q2…'
                  }
                  aria-describedby={`${id}-ids-hint`}
                  className="font-mono text-xs md:text-xs"
                />
                <span id={`${id}-ids-hint`} className="text-xs text-muted-foreground">
                  {t('idsHint')}
                </span>
              </div>
            ))}
          {c.mode === 'metadata' && mode === 'metadata' && (
            <div className="ml-7 flex flex-col gap-1">
              <Label htmlFor={`${id}-tags`} className="text-xs">
                {t(`tags.${tag}`)}
              </Label>
              <Input
                id={`${id}-tags`}
                name="tags"
                defaultValue={initial?.mode === 'metadata' ? values.join(', ') : ''}
                placeholder="acme-shop"
                aria-describedby={`${id}-tags-hint`}
                className="font-mono text-xs md:text-xs"
              />
              <span id={`${id}-tags-hint`} className="text-xs text-muted-foreground">
                {t('tagsHint')}
              </span>
            </div>
          )}
        </div>
      ))}
    </fieldset>
  )
}
