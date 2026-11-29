import type { CostShareInput, CostSplit } from '@octadash/db'
import { SPLIT_MODES } from '@octadash/integrations'
import { parseAmount } from './costs'
import { digitsOf } from './money'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

/** Every product's part from the form of an account's page, by row. */
export function partsOf(
  formData: FormData,
  productIds: Set<string>,
): { split: CostSplit; shares: (CostShareInput & { projectId: string })[] } {
  const tagsOf = new Map<string, string[]>()
  for (const [field, value] of formData.entries()) {
    if (!field.startsWith('owner:') || typeof value !== 'string') continue
    const tag = field.slice('owner:'.length)
    if (!tag || !productIds.has(value)) continue
    tagsOf.set(value, [...(tagsOf.get(value) ?? []), tag])
  }
  const rest = new Set(
    formData
      .getAll('rest')
      .map(text)
      .filter((id) => productIds.has(id)),
  )
  const split = text(formData.get('split'))
  const mode: CostSplit = (SPLIT_MODES as string[]).includes(split) ? (split as CostSplit) : 'equal'
  const ids = [...new Set([...tagsOf.keys(), ...rest])]
  return {
    split: mode,
    shares: ids.map((projectId) => {
      const typed = text(formData.get(`percent:${projectId}`)).replace(',', '.')
      const percent = Number(typed)
      return {
        projectId,
        tags: (tagsOf.get(projectId) ?? []).slice(0, 500),
        rest: rest.has(projectId),
        percent: mode === 'percent' && typed && Number.isFinite(percent) ? percent : null,
      }
    }),
  }
}

/** A fixed bill from its form; an error key when a field is wrong. */
export function billFrom(
  formData: FormData,
):
  | { error: 'currency' | 'amount' | 'startsOn' }
  | { amount: number; currency: string; every: 'month' | 'year'; startsOn: string } {
  const currency = text(formData.get('currency')).toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) return { error: 'currency' }
  const amount = parseAmount(text(formData.get('amount')), digitsOf(currency))
  if (amount === null || amount <= 0) return { error: 'amount' }
  const startsOn = text(formData.get('startsOn'))
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn) || Number.isNaN(Date.parse(startsOn)))
    return { error: 'startsOn' }
  return {
    amount,
    currency,
    every: text(formData.get('every')) === 'year' ? 'year' : 'month',
    startsOn,
  }
}
