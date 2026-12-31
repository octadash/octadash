'use client'

import type { ConnectionRule } from '@octadash/db'
import { useTranslations } from 'next-intl'
import type React from 'react'
import { useId, useState } from 'react'
import {
  addMoneyWebhookAction,
  serveMoneyAction,
  stopMoneyAction,
  updateMoneyKeysAction,
} from '@/actions/money'
import { ActionForm } from './action-form'
import { CopyField } from './copy-field'
import { Field } from './field'
import { MoneyRuleFields } from './money-rule-fields'
import { SubmitButton } from './submit-button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'

interface Gateway {
  id: string
  name: string
  hasProducts: boolean
  /** One key serves several apps (RevenueCat): By app is the first rule. */
  hasApps?: boolean
}

type Choice = { id: string; name: string }

/** Where a product starts when another one already takes All: by app, products or metadata. */
function narrowRule(gateway: Gateway): ConnectionRule {
  if (gateway.hasApps) return { mode: 'apps', values: [] }
  return gateway.hasProducts ? { mode: 'products', values: [] } : { mode: 'metadata', values: [] }
}

/** The product a form acts for: by slug on its Money page, by id on the account's page. */
export type ProductRef = { slug: string } | { project: string }

function ProductInput({ of }: { of: ProductRef }) {
  return 'slug' in of ? (
    <input type="hidden" name="slug" value={of.slug} />
  ) : (
    <input type="hidden" name="project" value={of.project} />
  )
}

/** Which payments are this product's, on a connection it already uses. */
export function MoneyRuleForm({
  of,
  connectionId,
  gateway,
  product,
  rule,
  apps = null,
}: {
  of: ProductRef
  connectionId: string
  gateway: Gateway
  product: string
  rule: ConnectionRule
  /** The account's apps (RevenueCat), read with its key; null to type ids. */
  apps?: Choice[] | null
}) {
  const t = useTranslations('moneySetup')
  return (
    <ActionForm action={serveMoneyAction} doneMessage={t('saved')}>
      <ProductInput of={of} />
      <input type="hidden" name="connection" value={connectionId} />
      <MoneyRuleFields
        gateway={gateway}
        product={product}
        products={null}
        apps={apps}
        initial={rule}
      />
      <p className="text-xs text-muted-foreground">{t('ruleNote')}</p>
      <SubmitButton variant="outline" className="self-start">
        {t('saveRule')}
      </SubmitButton>
    </ActionForm>
  )
}

/** An account of the organization this product could use: another product's, or none's. */
export interface UsableAccount {
  id: string
  /** "Stripe · Main account", or the name alone when it is the gateway's. */
  label: string
  gateway: Gateway
  /** The products it serves; empty when none does. */
  serves: string
  /** Another product takes All, so this one starts on products or metadata. */
  allTaken: boolean
  /** The account's apps (RevenueCat), read with its key; null to type ids. */
  apps?: Choice[] | null
}

/**
 * "Add an account" on a product's Money page: use an account the
 * organization already has, with this product's rule, or connect a new one
 * (`children`). Accounts of other products appear only here, as a choice.
 */
export function MoneyAddAccount({
  slug,
  product,
  accounts,
  children,
}: {
  slug: string
  product: string
  accounts: UsableAccount[]
  children: React.ReactNode
}) {
  const t = useTranslations('moneySetup.add')
  const id = useId()
  const [choice, setChoice] = useState(accounts.some((a) => !a.serves) ? 'use' : 'new')
  const [picked, setPicked] = useState(accounts[0]?.id ?? '')
  if (accounts.length === 0) return <>{children}</>
  const account = accounts.find((a) => a.id === picked) ?? accounts[0]
  return (
    <div className="flex flex-col gap-5">
      <RadioGroup value={choice} onValueChange={setChoice} aria-label={t('title')}>
        <div className="flex items-start gap-3">
          <RadioGroupItem id={`${id}-use`} value="use" className="mt-0.5" />
          <Label htmlFor={`${id}-use`} className="flex flex-col items-start gap-0.5">
            <span>{t('use')}</span>
            <span className="text-xs font-normal text-muted-foreground">{t('useHint')}</span>
          </Label>
        </div>
        <div className="flex items-start gap-3">
          <RadioGroupItem id={`${id}-new`} value="new" className="mt-0.5" />
          <Label htmlFor={`${id}-new`} className="flex flex-col items-start gap-0.5">
            <span>{t('new')}</span>
            <span className="text-xs font-normal text-muted-foreground">{t('newHint')}</span>
          </Label>
        </div>
      </RadioGroup>
      {choice === 'use' && account ? (
        <ActionForm action={serveMoneyAction} className="flex flex-col gap-4">
          <input type="hidden" name="slug" value={slug} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-account`}>{t('which')}</Label>
            <NativeSelect
              id={`${id}-account`}
              name="connection"
              value={account.id}
              onChange={(e) => setPicked(e.target.value)}
            >
              {accounts.map((a) => (
                <NativeSelectOption key={a.id} value={a.id}>
                  {`${a.label}, ${a.serves ? t('serves', { products: a.serves }) : t('free')}`}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <MoneyRuleFields
            key={account.id}
            gateway={account.gateway}
            product={product}
            products={null}
            apps={account.apps ?? null}
            initial={account.allTaken ? narrowRule(account.gateway) : undefined}
          />
          <SubmitButton name="intent" value="reuse" className="self-start">
            {t('button', { product })}
          </SubmitButton>
        </ActionForm>
      ) : (
        children
      )}
    </div>
  )
}

/**
 * RevenueCat's authorization header value is shown once; a lost one is
 * replaced with a new one, saved with "Update keys" and pasted in RevenueCat.
 */
function NewHeaderToken() {
  const t = useTranslations('moneySetup')
  const id = useId()
  const [token, setToken] = useState('')
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="flex items-center gap-2 text-sm">
        <input
          id={id}
          type="checkbox"
          className="size-4 accent-brand"
          checked={Boolean(token)}
          onChange={(event) =>
            setToken(
              event.target.checked
                ? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
                    b.toString(16).padStart(2, '0'),
                  ).join('')
                : '',
            )
          }
        />
        {t('revenuecatNewToken')}
      </label>
      {token && (
        <div className="flex flex-col gap-1.5">
          <input type="hidden" name="webhookSecret" value={token} />
          <CopyField
            value={token}
            label={t('revenuecatToken')}
            copyLabel={t('copy')}
            copiedLabel={t('copied')}
          />
          <span className="text-xs text-muted-foreground">{t('revenuecatNewTokenHint')}</span>
        </div>
      )}
    </div>
  )
}

/** A new read-only key or webhook secret, when one was rotated or was wrong. */
export function MoneyKeysForm({
  connectionId,
  gateway,
}: {
  connectionId: string
  gateway: Gateway
}) {
  const t = useTranslations('moneySetup')
  return (
    <ActionForm action={updateMoneyKeysAction} doneMessage={t('saved')}>
      <input type="hidden" name="connection" value={connectionId} />
      <Field label={t('key', { gateway: gateway.name })} hint={t('keysKeep')}>
        <Input
          type="password"
          name="key"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
        />
      </Field>
      {gateway.id === 'revenuecat' && <NewHeaderToken />}
      {gateway.id !== 'asaas' && gateway.id !== 'abacatepay' && gateway.id !== 'revenuecat' && (
        <Field label={t('signingSecret')} hint={t('keysKeep')}>
          <Input
            type="password"
            name="webhookSecret"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        </Field>
      )}
      <SubmitButton variant="outline" className="self-start">
        {t('updateKeys')}
      </SubmitButton>
    </ActionForm>
  )
}

/**
 * "Stop using here", confirmed: the product stops reading payments from the
 * account. The account stays in Integrations, for the other products.
 */
export function StopMoneyDialog({
  of,
  connectionId,
  name,
  product,
  others,
}: {
  of: ProductRef
  connectionId: string
  /** The account's name. */
  name: string
  /** The product that stops, named on the account's page; omitted on its own page. */
  product?: string
  /** Other products still using the account. */
  others: number
}) {
  const t = useTranslations('moneySetup.stop')
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive">
          {product ? t('buttonFor', { product }) : t('button')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {product ? t('titleFor', { name, product }) : t('title', { name })}
          </AlertDialogTitle>
          <AlertDialogDescription>{others > 0 ? t('body') : t('bodyLast')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={stopMoneyAction} className="flex flex-col gap-3">
          <ProductInput of={of} />
          <input type="hidden" name="connection" value={connectionId} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('confirm')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/**
 * "Add a product" on a payment account's page: one more product takes its
 * payments from the account, by its own rule. The same as "Use it here too"
 * on that product's Money page.
 */
export function MoneyAddProductForm({
  connectionId,
  gateway,
  products,
  allTaken,
  apps = null,
}: {
  connectionId: string
  gateway: Gateway
  /** The account's apps (RevenueCat), read with its key; null to type ids. */
  apps?: Choice[] | null
  /** Products that do not use the account yet. */
  products: { id: string; name: string }[]
  /** Another product already takes All, so this one starts on products or metadata. */
  allTaken: boolean
}) {
  const t = useTranslations('accounts.money')
  const id = useId()
  const [picked, setPicked] = useState(products[0]?.id ?? '')
  const name = products.find((p) => p.id === picked)?.name ?? ''
  return (
    <ActionForm action={serveMoneyAction} doneMessage={t('added')} className="flex flex-col gap-4">
      <input type="hidden" name="connection" value={connectionId} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-product`}>{t('addWhich')}</Label>
        <NativeSelect
          id={`${id}-product`}
          name="project"
          value={picked}
          onChange={(e) => setPicked(e.target.value)}
        >
          {products.map((p) => (
            <NativeSelectOption key={p.id} value={p.id}>
              {p.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <MoneyRuleFields
        key={picked}
        gateway={gateway}
        product={name}
        products={null}
        apps={apps}
        initial={allTaken ? narrowRule(gateway) : undefined}
      />
      <p className="text-xs text-muted-foreground">{t('addNote')}</p>
      <SubmitButton name="intent" value="add" className="self-start">
        {t('addButton', { product: name })}
      </SubmitButton>
    </ActionForm>
  )
}

/** "Add the webhook in Asaas" (or AbacatePay): Octadash adds or fixes it with the account's key. */
export function MoneyWebhookButton({
  connectionId,
  gateway,
}: {
  connectionId: string
  gateway: string
}) {
  const t = useTranslations('moneySetup')
  return (
    <ActionForm action={addMoneyWebhookAction} doneMessage={t('webhookCreated', { gateway })}>
      <input type="hidden" name="connection" value={connectionId} />
      <SubmitButton variant="outline" size="sm" className="self-start">
        {t('webhookAgain', { gateway })}
      </SubmitButton>
    </ActionForm>
  )
}
