import { uuidv7 } from '@octadash/core'
import { type Expense, getExpense, setExpenseReceipt } from '@octadash/db'
import { RECEIPT_MAX_BYTES, receiptName, receiptType } from '@/lib/receipts'
import { services } from './context'
import { sees } from './session'

export type ReceiptResult = 'attached' | 'notFound' | 'type' | 'size' | 'empty' | 'noStorage'

/** receipts/<org>/<expense>/<id>: outside files/, so retention never removes it. */
const keyOf = (orgId: string, expenseId: string) => `receipts/${orgId}/${expenseId}/${uuidv7()}`

/** Deletes a receipt's file; a failure leaves a stray file, never a broken expense. */
export async function dropReceiptFile(key: string | null | undefined) {
  const { files } = services()
  if (!key || !files) return
  await files.delete([key]).catch(() => undefined)
}

/**
 * Keeps `bytes` as the expense's receipt, replacing the one it had. The kind is
 * read from the bytes; only PDF and photos up to 10 MB are kept.
 */
export async function attachReceipt(
  orgId: string,
  expenseId: string,
  name: string,
  bytes: Uint8Array,
): Promise<ReceiptResult> {
  const { db, files } = services()
  if (!files) return 'noStorage'
  if (bytes.length === 0) return 'empty'
  if (bytes.length > RECEIPT_MAX_BYTES) return 'size'
  const type = receiptType(bytes)
  if (!type) return 'type'
  if (!(await getExpense(db, orgId, expenseId))) return 'notFound'
  const key = keyOf(orgId, expenseId)
  await files.put(key, bytes, type)
  const saved = await setExpenseReceipt(db, orgId, expenseId, {
    key,
    name: receiptName(name, type),
    type,
    bytes: bytes.length,
  })
  if (!saved) {
    // Deleted meanwhile: the file has no expense to belong to.
    await dropReceiptFile(key)
    return 'notFound'
  }
  await dropReceiptFile(saved.replaced)
  return 'attached'
}

/** Takes the receipt away from an expense. False when the expense is not this organization's. */
export async function removeReceipt(orgId: string, expenseId: string): Promise<boolean> {
  const saved = await setExpenseReceipt(services().db, orgId, expenseId, null)
  if (!saved) return false
  await dropReceiptFile(saved.replaced)
  return true
}

/**
 * Whether someone who sees `access` may open an expense's receipt: everyone
 * who sees the whole organization; a member limited to some products only for
 * an expense one of their products pays.
 */
export function seesExpense(access: string[] | null, expense: Expense): boolean {
  if (access === null) return true
  if (expense.owner === 'all') return access.length > 0
  return expense.shares.some((s) => sees(access, s.projectId))
}
