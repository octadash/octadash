'use server'

import {
  addCashBalance,
  checkCard,
  deleteCard,
  deleteExpense,
  getOrganizationSettings,
  listExpenses,
  saveCard,
  saveExpense,
  setTaxRate,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getLocale, getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { parseAmount } from '@/lib/costs'
import { type ExpenseDraft, expenseFromDraft, likelyDuplicate } from '@/lib/expenses'
import { digitsOf } from '@/lib/money'
import { dayIn } from '@/lib/period'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { dropReceiptFile } from '@/server/receipts'
import { requireManager } from '@/server/session'
import { listProjects } from '@/server/visible'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '')

function sharesOf(value: string): ExpenseDraft['shares'] {
  try {
    const parsed: unknown = JSON.parse(value || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((s) =>
      s && typeof s === 'object' && typeof (s as { projectId?: unknown }).projectId === 'string'
        ? [
            {
              projectId: (s as { projectId: string }).projectId,
              percent:
                typeof (s as { percent?: unknown }).percent === 'number'
                  ? (s as { percent: number }).percent
                  : null,
            },
          ]
        : [],
    )
  } catch {
    return []
  }
}

/** "Save" on Register an expense and on Edit: creates it, or changes the one with `id`. */
export async function saveExpenseAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('expenses.errors')
  const { org, user } = await requireManager()
  const { db } = services()
  const currency = text(formData.get('currency')).trim().toUpperCase()
  const amount = parseAmount(text(formData.get('amount')), digitsOf(currency || 'USD'))
  if (amount === null || amount <= 0) return { error: t('amount') }
  const projects = await listProjects(db, org.id)
  const draft: ExpenseDraft = {
    description: text(formData.get('description')),
    vendor: text(formData.get('vendor')),
    category: text(formData.get('category')),
    tag: text(formData.get('tag')),
    amount,
    currency,
    kind: text(formData.get('kind')),
    boughtOn: text(formData.get('boughtOn')),
    firstPaymentOn: text(formData.get('firstPaymentOn')) || null,
    installments: Number(text(formData.get('installments')) || 1),
    every: text(formData.get('every')),
    endsOn: text(formData.get('endsOn')) || null,
    coversMonths: text(formData.get('coversMonths')).trim()
      ? Number(text(formData.get('coversMonths')))
      : null,
    owner: text(formData.get('owner')),
    split: text(formData.get('split')),
    shares: sharesOf(text(formData.get('shares'))),
  }
  const built = expenseFromDraft(draft, new Set(projects.map((p) => p.id)))
  if ('error' in built) return { error: t(built.error) }
  const id = text(formData.get('id')) || undefined
  if (text(formData.get('duplicateOk')) !== '1') {
    const twin = likelyDuplicate(built.input, await listExpenses(db, org.id), id)
    if (twin) {
      const day = new Intl.DateTimeFormat(await getLocale(), {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }).format(new Date(`${twin.boughtOn}T12:00:00Z`))
      return { error: t('duplicate', { name: twin.description, day }), confirm: 'duplicate' }
    }
  }
  const saved = await saveExpense(db, org.id, built.input, { id, userId: user.id })
  if (!saved) return { error: t('notFound') }
  await audit(
    id ? 'update_expense' : 'add_expense',
    { id: id ?? null, name: draft.description },
    {
      ...draft,
    },
  )
  revalidatePath('/', 'layout')
  return { done: true }
}

/** "Delete" on an expense, confirmed: it leaves every month it counted in. */
export async function deleteExpenseAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('expenses.errors')
  const { org } = await requireManager()
  const deleted = await deleteExpense(services().db, org.id, text(formData.get('id')))
  if (!deleted) return { error: t('notFound') }
  await dropReceiptFile(deleted.receiptKey)
  await audit('delete_expense', { id: text(formData.get('id')) })
  revalidatePath('/', 'layout')
  return { done: true }
}

/**
 * "Save" on Tax: the organization's rate and each product's own. An empty
 * field removes the rate; Octadash never works one out.
 */
export async function saveTaxRatesAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('expenses.errors')
  const { org } = await requireManager()
  const { db } = services()
  const projects = await listProjects(db, org.id)
  const known = new Set(projects.map((p) => p.id))
  const parse = (value: string): number | null | 'bad' => {
    const clean = value.trim().replace(',', '.')
    if (!clean) return null
    const n = Number(clean)
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 'bad'
  }
  const changes: { projectId: string | null; percent: number | null }[] = []
  for (const [key, value] of formData.entries()) {
    if (typeof value !== 'string') continue
    if (key !== 'rate:org' && !key.startsWith('rate:')) continue
    const projectId = key === 'rate:org' ? null : key.slice(5)
    if (projectId !== null && !known.has(projectId)) continue
    const percent = parse(value)
    if (percent === 'bad') return { error: t('rate') }
    changes.push({ projectId, percent })
  }
  for (const c of changes) await setTaxRate(db, org.id, c.projectId, c.percent)
  if (changes.length > 0) await audit('set_tax_rate', {}, { rates: changes })
  revalidatePath('/', 'layout')
  return { done: true }
}

/**
 * "Save" on Cash: what the organization has today (or on a day), in its
 * currency, for runway. Each one typed is kept; the newest counts.
 */
export async function saveCashBalanceAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('result.cash.errors')
  const { org, user, access } = await requireManager()
  if (access !== null) return { error: t('wholeOrg') }
  const { db } = services()
  const { currency, timeZone } = await getOrganizationSettings(db, org.id)
  const amount = parseAmount(text(formData.get('amount')), digitsOf(currency))
  if (amount === null) return { error: t('amount') }
  const today = dayIn(new Date(), timeZone)
  const onDay = text(formData.get('onDay')) || today
  if (!/^\d{4}-\d{2}-\d{2}$/.test(onDay) || onDay > today) return { error: t('day') }
  await addCashBalance(db, { orgId: org.id, amount, currency, onDay, createdBy: user.id })
  await audit('set_cash_balance', {}, { amount, currency, onDay })
  revalidatePath('/', 'layout')
  return { done: true }
}

/** "Add card" in Cards: a name, the day the bill closes and the day it is due. */
export async function saveCardAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('expenses.cards.errors')
  const { org } = await requireManager()
  const card = {
    name: text(formData.get('name')),
    closingDay: Number(text(formData.get('closingDay'))),
    dueDay: Number(text(formData.get('dueDay'))),
  }
  const problem = checkCard(card)
  if (problem) return { error: t(problem) }
  const id = text(formData.get('id')) || undefined
  const saved = await saveCard(services().db, org.id, { ...card, ...(id ? { id } : {}) })
  if (!saved) return { error: t('notFound') }
  await audit('save_card', { id: saved, name: card.name.trim() }, card)
  revalidatePath('/', 'layout')
  return { done: true }
}

/** The bin next to a card: expenses paid with it keep their dates. */
export async function deleteCardAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('expenses.cards.errors')
  const { org } = await requireManager()
  const id = text(formData.get('id'))
  if (!(await deleteCard(services().db, org.id, id))) return { error: t('notFound') }
  await audit('delete_card', { id, name: text(formData.get('name')) || null })
  revalidatePath('/', 'layout')
  return { done: true }
}
