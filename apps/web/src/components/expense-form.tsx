'use client'

import {
  addMonths,
  cardDueDate,
  EXPENSE_CATEGORIES,
  type Expense,
  type ExpenseKind,
  type ExpenseOwner,
  type ExpenseSplit,
  expenseCharges,
  type PaymentCard,
  splitCents,
} from '@octadash/db/expense-rules'
import { PlusIcon, XIcon } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { use, useState } from 'react'
import { deleteExpenseAction, saveExpenseAction } from '@/actions/expenses'
import { parseAmount } from '@/lib/costs'
import { digitsOf, formatMoney } from '@/lib/money'
import { ActionForm, FormStateContext } from './action-form'
import { Option, OptionGroup } from './choice'
import { Field } from './field'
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
} from './ui/dialog'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { useUrlDialogClose } from './url-dialog'

type Product = { id: string; name: string }
type When = 'this' | 'next' | 'other'

/** Closes the `?dialog=` the form lives in, at once. */
function useClose() {
  const closeDialog = useUrlDialogClose()
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  return () => {
    if (closeDialog) return closeDialog({ refresh: true })
    const next = new URLSearchParams(params.toString())
    next.delete('dialog')
    const query = next.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
    router.refresh()
  }
}

/**
 * "Add product": its own dialog over the form, with the products not chosen
 * yet. One product (`single`) or several.
 */
function AddProductDialog({
  open,
  onOpenChange,
  products,
  single,
  onAdd,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  products: Product[]
  single: boolean
  onAdd: (ids: string[]) => void
}) {
  const t = useTranslations('expenses.form')
  const [picked, setPicked] = useState<string[]>([])
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (next) setPicked([])
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{single ? t('pickProduct') : t('addProduct')}</DialogTitle>
          <DialogDescription>
            {single ? t('pickProductHint') : t('addProductHint')}
          </DialogDescription>
        </DialogHeader>
        {products.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noMoreProducts')}</p>
        ) : (
          <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
            {products.map((p) => {
              const checked = picked.includes(p.id)
              const id = `pick-${p.id}`
              return (
                <li key={p.id} className="flex items-center gap-2 rounded-md px-1 py-1.5">
                  {single ? (
                    <input
                      id={id}
                      type="radio"
                      name="pick"
                      checked={checked}
                      onChange={() => setPicked([p.id])}
                      className="size-4 accent-brand"
                    />
                  ) : (
                    <Checkbox
                      id={id}
                      checked={checked}
                      onCheckedChange={(on) =>
                        setPicked((was) =>
                          on === true ? [...was, p.id] : was.filter((x) => x !== p.id),
                        )
                      }
                    />
                  )}
                  <Label htmlFor={id} className="font-normal">
                    {p.name}
                  </Label>
                </li>
              )
            })}
          </ul>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose asChild>
            <Button variant="outline">{t('cancel')}</Button>
          </DialogClose>
          <Button
            disabled={picked.length === 0}
            onClick={() => {
              onAdd(picked)
              onOpenChange(false)
            }}
          >
            {single ? t('choose') : t('add')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Register an expense, or edit one: what it was, how it is paid (once, in
 * installments, every month or year) with the months it falls in, and who
 * pays it. Adding a product opens its own dialog, never a list in the form.
 */
export function ExpenseForm({
  expense,
  products,
  currency,
  today,
  product,
  cards = [],
}: {
  expense?: Expense
  /** Every product of the organization. */
  products: Product[]
  /** The organization's currency, the default. */
  currency: string
  today: string
  /** On a product's page: the owner a new expense starts with. */
  product?: Product
  /** The organization's cards: picking one dates the payment on its bill. */
  cards?: PaymentCard[]
}) {
  const t = useTranslations('expenses.form')
  const c = useTranslations('expenses.category')
  const locale = useLocale()
  const close = useClose()
  const digits = (cur: string) => digitsOf(/^[A-Z]{3}$/.test(cur) ? cur : currency)
  const majorOf = (minor: number, cur: string) =>
    (minor / 10 ** digits(cur))
      .toFixed(digits(cur))
      .replace('.', locale.startsWith('pt') ? ',' : '.')

  const [kind, setKind] = useState<ExpenseKind>(expense?.kind ?? 'once')
  const [owner, setOwner] = useState<ExpenseOwner>(
    expense?.owner ?? (product ? 'product' : 'general'),
  )
  const [split, setSplit] = useState<ExpenseSplit>(expense?.split ?? 'percent')
  const [shares, setShares] = useState<{ projectId: string; percent: string }[]>(
    expense
      ? expense.shares.map((s) => ({
          projectId: s.projectId,
          percent: s.percent === null ? '' : String(s.percent),
        }))
      : product
        ? [{ projectId: product.id, percent: '' }]
        : [],
  )
  const [amount, setAmount] = useState(expense ? majorOf(expense.amount, expense.currency) : '')
  const [cur, setCur] = useState(expense?.currency ?? currency)
  const [boughtOn, setBoughtOn] = useState(expense?.boughtOn ?? today)
  const [installments, setInstallments] = useState(String(expense?.installments ?? 3))
  const [every, setEvery] = useState<'month' | 'year'>(expense?.every ?? 'month')
  const initialWhen: When = !expense
    ? 'this'
    : expense.firstPaymentOn === expense.boughtOn
      ? 'this'
      : expense.firstPaymentOn === addMonths(expense.boughtOn, 1)
        ? 'next'
        : 'other'
  const [when, setWhen] = useState<When>(initialWhen)
  const [firstDate, setFirstDate] = useState(expense?.firstPaymentOn ?? today)
  const [endsOn, setEndsOn] = useState(expense?.endsOn ?? '')
  const [covers, setCovers] = useState(expense?.coversMonths ? String(expense.coversMonths) : '')
  const [picking, setPicking] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const [cardId, setCardId] = useState('')
  const card = cards.find((c) => c.id === cardId)
  const firstPaymentOn = card
    ? cardDueDate(boughtOn, card.closingDay, card.dueDay)
    : when === 'this'
      ? boughtOn
      : when === 'next'
        ? addMonths(boughtOn, 1)
        : firstDate
  const minor = parseAmount(amount, digits(cur))
  const nameOf = (id: string) => products.find((p) => p.id === id)?.name ?? t('deletedProduct')
  const money = (value: number) =>
    formatMoney(value, /^[A-Z]{3}$/.test(cur) ? cur : currency, locale)
  const dateName = (day: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date(`${day}T12:00:00Z`),
    )

  const coversMonths = Math.max(0, Math.min(120, Math.floor(Number(covers) || 0)))
  const monthName = (day: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(day)
      ? new Intl.DateTimeFormat(locale, {
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        }).format(new Date(`${day}T12:00:00Z`))
      : ''

  // The months it falls in, as the person types.
  const preview =
    minor && minor > 0 && /^\d{4}-\d{2}-\d{2}$/.test(firstPaymentOn) && kind !== 'once'
      ? expenseCharges(
          {
            kind,
            amount: minor,
            boughtOn,
            firstPaymentOn,
            installments: Math.max(1, Math.min(120, Number(installments) || 1)),
            every,
            endsOn: kind === 'recurring' && endsOn ? endsOn : null,
          },
          'paid',
          '0000-01-01',
          kind === 'recurring'
            ? addMonths(firstPaymentOn, every === 'year' ? 24 : 2)
            : '9999-12-31',
        )
      : []

  const percentSum = shares.reduce((n, s) => n + (Number(s.percent.replace(',', '.')) || 0), 0)
  const chosenIds = shares.map((s) => s.projectId)
  const sharesJson = JSON.stringify(
    shares.map((s) => ({
      projectId: s.projectId,
      percent: s.percent === '' ? null : Number(s.percent.replace(',', '.')),
    })),
  )
  const owners: ExpenseOwner[] = ['product', 'products', 'all', 'general', 'ignore']
  const splits: ExpenseSplit[] =
    owner === 'all' ? ['equal', 'traffic', 'revenue'] : ['percent', 'equal', 'traffic', 'revenue']
  const shownSplit = owner === 'all' && split === 'percent' ? 'equal' : split

  return (
    <>
      <ActionForm action={saveExpenseAction} onDone={close}>
        {expense && <input type="hidden" name="id" value={expense.id} />}
        <input type="hidden" name="firstPaymentOn" value={firstPaymentOn} />
        <input type="hidden" name="shares" value={sharesJson} />
        <input type="hidden" name="split" value={shownSplit} />
        <Field label={t('description')} hint={t('descriptionHint')}>
          <Input
            name="description"
            required
            maxLength={200}
            defaultValue={expense?.description}
            placeholder={t('descriptionPlaceholder')}
          />
        </Field>
        <div className="flex flex-wrap gap-3">
          <Field
            label={t('amount')}
            hint={
              kind === 'recurring'
                ? t('amountEach')
                : kind === 'installments'
                  ? t('amountTotal')
                  : undefined
            }
          >
            <Input
              name="amount"
              required
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="29,90"
              className="w-36 tabular-nums"
            />
          </Field>
          <Field label={t('currency')}>
            <Input
              name="currency"
              required
              maxLength={3}
              value={cur}
              onChange={(e) => setCur(e.target.value.toUpperCase())}
              className="w-24 font-mono uppercase"
            />
          </Field>
          <Field label={t('boughtOn')} hint={t('boughtOnHint')}>
            <Input
              name="boughtOn"
              type="date"
              required
              value={boughtOn}
              onChange={(e) => setBoughtOn(e.target.value)}
              className="w-44"
            />
          </Field>
        </div>
        <div className="flex flex-wrap gap-3">
          <Field label={t('vendor')} hint={t('vendorHint')} className="min-w-48 flex-1">
            <Input name="vendor" maxLength={120} defaultValue={expense?.vendor} />
          </Field>
          <Field label={t('categoryLabel')}>
            <NativeSelect name="category" defaultValue={expense?.category ?? 'other'}>
              {EXPENSE_CATEGORIES.map((id) => (
                <NativeSelectOption key={id} value={id}>
                  {c(id)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </div>

        <OptionGroup legend={t('howPaid')}>
          {(['once', 'installments', 'recurring'] as const).map((id) => (
            <Option
              key={id}
              name="kind"
              value={id}
              checked={kind === id}
              onChange={() => setKind(id)}
            >
              {t(`kind.${id}`)}
            </Option>
          ))}
        </OptionGroup>

        {kind === 'installments' && (
          <Field label={t('installments')}>
            <Input
              name="installments"
              type="number"
              min={2}
              max={120}
              value={installments}
              onChange={(e) => setInstallments(e.target.value)}
              className="w-24 tabular-nums"
            />
          </Field>
        )}
        {kind === 'recurring' && (
          <OptionGroup legend={t('every')}>
            {(['month', 'year'] as const).map((id) => (
              <Option
                key={id}
                name="every"
                value={id}
                checked={every === id}
                onChange={() => setEvery(id)}
              >
                {t(`everyOf.${id}`)}
              </Option>
            ))}
          </OptionGroup>
        )}

        {cards.length > 0 && (
          <Field label={t('card')} hint={t('cardHint')}>
            <NativeSelect value={cardId} onChange={(e) => setCardId(e.target.value)}>
              <NativeSelectOption value="">{t('noCard')}</NativeSelectOption>
              {cards.map((c) => (
                <NativeSelectOption key={c.id} value={c.id}>
                  {c.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        )}
        {card ? (
          <p role="status" className="text-sm">
            {t(kind === 'once' ? 'cardPaid' : 'cardFirst', {
              date: new Intl.DateTimeFormat(locale, {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
                timeZone: 'UTC',
              }).format(new Date(`${firstPaymentOn}T12:00:00Z`)),
              card: card.name,
            })}
          </p>
        ) : kind !== 'once' ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium">
              {kind === 'installments' ? t('firstInstallment') : t('startsOn')}
            </legend>
            <div className="flex flex-wrap items-center gap-2">
              {(['this', 'next', 'other'] as const).map((id) => (
                <Option
                  key={id}
                  name="when"
                  value={id}
                  checked={when === id}
                  onChange={() => setWhen(id)}
                >
                  {t(`when.${id}`)}
                </Option>
              ))}
              {when === 'other' && (
                <Input
                  type="date"
                  aria-label={t('firstDate')}
                  value={firstDate}
                  onChange={(e) => setFirstDate(e.target.value)}
                  className="w-44"
                />
              )}
            </div>
            <p className="text-xs text-muted-foreground">{t('whenHint')}</p>
          </fieldset>
        ) : (
          <Field label={t('paidOn')} hint={t('paidOnHint')}>
            <Input
              type="date"
              value={when === 'this' ? boughtOn : firstDate}
              onChange={(e) => {
                setWhen(e.target.value === boughtOn ? 'this' : 'other')
                setFirstDate(e.target.value)
              }}
              className="w-44"
            />
          </Field>
        )}
        {kind === 'recurring' && (
          <Field label={t('endsOn')} hint={t('endsOnHint')}>
            <Input
              name="endsOn"
              type="date"
              value={endsOn}
              onChange={(e) => setEndsOn(e.target.value)}
              className="w-44"
            />
          </Field>
        )}
        {kind !== 'recurring' && (
          <Field label={t('covers')} hint={t('coversHint')}>
            <span className="flex items-center gap-2">
              <Input
                name="coversMonths"
                type="number"
                min={1}
                max={120}
                value={covers}
                onChange={(e) => setCovers(e.target.value)}
                placeholder="12"
                className="w-24 tabular-nums"
              />
              <span className="text-sm text-muted-foreground">{t('coversUnit')}</span>
            </span>
          </Field>
        )}
        {kind !== 'recurring' && minor && minor > 0 && coversMonths > 1 && (
          <p className="-mt-2 text-xs text-muted-foreground tabular-nums">
            {t('coversEach', {
              amount: money(splitCents(minor, coversMonths)[0] ?? 0),
              from: monthName(boughtOn),
              to: monthName(addMonths(boughtOn, coversMonths - 1)),
            })}
          </p>
        )}
        {kind === 'recurring' && every === 'year' && (
          <p className="-mt-2 text-xs text-muted-foreground">{t('yearUseHint')}</p>
        )}
        {preview.length > 0 && (
          <div className="rounded-lg border border-border bg-secondary/40 p-3 text-sm">
            <p className="mb-1 font-medium">{t('preview')}</p>
            <ul className="flex flex-col gap-0.5 tabular-nums">
              {preview.slice(0, 12).map((charge) => (
                <li key={charge.day} className="flex justify-between gap-3">
                  <span>
                    {dateName(charge.day)}
                    {charge.of
                      ? ` · ${t('installmentOf', { n: charge.number, of: charge.of })}`
                      : ''}
                  </span>
                  <span>{money(charge.amount)}</span>
                </li>
              ))}
            </ul>
            {kind === 'recurring' && (
              <p className="mt-1 text-xs text-muted-foreground">
                {endsOn ? t('previewUntil', { date: dateName(endsOn) }) : t('previewOngoing')}
              </p>
            )}
            {kind === 'installments' && preview.length > 12 && (
              <p className="mt-1 text-xs text-muted-foreground">
                {t('previewMore', { count: preview.length - 12 })}
              </p>
            )}
          </div>
        )}

        <OptionGroup legend={t('owner')}>
          {owners.map((id) => (
            <Option
              key={id}
              name="owner"
              value={id}
              checked={owner === id}
              onChange={() => {
                setOwner(id)
                if (id === 'product') setShares((was) => was.slice(0, 1))
              }}
            >
              {t(`ownerOf.${id}`)}
            </Option>
          ))}
        </OptionGroup>
        <p className="-mt-2 text-xs text-muted-foreground">{t(`ownerHint.${owner}`)}</p>

        {(owner === 'product' || owner === 'products') && (
          <div className="flex flex-col gap-2">
            {shares.length > 0 && (
              <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                {shares.map((s, i) => (
                  <li key={s.projectId} className="flex items-center gap-3 px-3 py-2">
                    <span className="flex-1 truncate text-sm font-medium">
                      {nameOf(s.projectId)}
                    </span>
                    {owner === 'products' && shownSplit === 'percent' && (
                      <span className="flex items-center gap-1">
                        <Input
                          aria-label={t('percentOf', { product: nameOf(s.projectId) })}
                          inputMode="decimal"
                          value={s.percent}
                          onChange={(e) =>
                            setShares((was) =>
                              was.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)),
                            )
                          }
                          className="w-20 text-right tabular-nums"
                        />
                        <span aria-hidden className="text-sm text-muted-foreground">
                          %
                        </span>
                      </span>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('remove', { product: nameOf(s.projectId) })}
                      onClick={() => setShares((was) => was.filter((_, j) => j !== i))}
                    >
                      <XIcon aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {(owner === 'products' || shares.length === 0) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => setPicking(true)}
              >
                <PlusIcon data-icon="inline-start" aria-hidden />
                {owner === 'product' ? t('pickProduct') : t('addProduct')}
              </Button>
            )}
            {owner === 'product' && shares.length === 1 && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="self-start px-0"
                onClick={() => setPicking(true)}
              >
                {t('changeProduct')}
              </Button>
            )}
          </div>
        )}

        {(owner === 'products' || owner === 'all') && (
          <OptionGroup legend={t('splitLabel')}>
            {splits.map((id) => (
              <Option
                key={id}
                name="splitChoice"
                checked={shownSplit === id}
                onChange={() => setSplit(id)}
              >
                {t(`split.${id}`)}
              </Option>
            ))}
          </OptionGroup>
        )}
        {owner === 'products' && shownSplit === 'percent' && shares.length > 0 && (
          <p
            className={
              percentSum > 100 ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
            }
          >
            {percentSum > 100
              ? t('percentOver')
              : t('percentRest', {
                  rest: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
                    Math.max(0, 100 - percentSum),
                  ),
                })}
          </p>
        )}
        {(owner === 'products' || owner === 'all') && shownSplit !== 'percent' && (
          <p className="-mt-2 text-xs text-muted-foreground">{t(`splitHint.${shownSplit}`)}</p>
        )}

        <Field label={t('tag')} hint={t('tagHint')}>
          <Input name="tag" maxLength={80} defaultValue={expense?.tag} />
        </Field>

        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton>{expense ? t('save') : t('create')}</SubmitButton>
          <SaveAnyway label={t('saveAnyway')} />
          {expense && (
            <Button type="button" variant="ghost" onClick={() => setConfirmDelete(true)}>
              {t('delete')}
            </Button>
          )}
        </div>
      </ActionForm>

      <AddProductDialog
        open={picking}
        onOpenChange={setPicking}
        single={owner === 'product'}
        products={products.filter((p) => !chosenIds.includes(p.id))}
        onAdd={(ids) =>
          setShares((was) =>
            owner === 'product'
              ? [{ projectId: ids[0] ?? '', percent: '' }]
              : [...was, ...ids.map((projectId) => ({ projectId, percent: '' }))],
          )
        }
      />

      {expense && (
        <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('deleteTitle', { name: expense.description })}</DialogTitle>
              <DialogDescription>{t('deleteBody')}</DialogDescription>
            </DialogHeader>
            <ActionForm action={deleteExpenseAction} onDone={close}>
              <input type="hidden" name="id" value={expense.id} />
              <div className="flex flex-wrap justify-end gap-2">
                <DialogClose asChild>
                  <Button variant="outline">{t('cancel')}</Button>
                </DialogClose>
                <SubmitButton variant="destructive">{t('deleteConfirm')}</SubmitButton>
              </div>
            </ActionForm>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

/** After "this looks like a duplicate": a second button that saves it anyway. */
function SaveAnyway({ label }: { label: string }) {
  const state = use(FormStateContext)
  if (state?.confirm !== 'duplicate') return null
  return (
    <SubmitButton variant="outline" name="duplicateOk" value="1">
      {label}
    </SubmitButton>
  )
}
