import { getExpense, getExpenseReceipt } from '@octadash/db'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { attachReceipt, removeReceipt, seesExpense } from '@/server/receipts'
import { canManage, signedInOrg } from '@/server/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const STATUS = { notFound: 404, type: 415, size: 413, empty: 400, noStorage: 503 } as const

/** Downloads an expense's receipt, for whoever sees the expense. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const signed = await signedInOrg()
  if (signed instanceof Response) return signed
  const { id } = await params
  const { db, files } = services()
  const expense = await getExpense(db, signed.org.id, id)
  if (!expense || !seesExpense(signed.access, expense)) return new Response(null, { status: 404 })
  const receipt = await getExpenseReceipt(db, signed.org.id, id)
  if (!receipt || !files) return new Response(null, { status: 404 })
  const body = await files.get(receipt.key)
  if (!body) return new Response(null, { status: 404 })
  return new Response(body, {
    headers: {
      'Content-Type': receipt.type,
      'Content-Length': String(body.length),
      // Always a download: a file never runs as a page of the panel.
      'Content-Disposition': `attachment; filename="${receipt.name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(receipt.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  })
}

/** "Attach receipt": a multipart form with the file in `file`. Owners and admins only. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const signed = await signedInOrg()
  if (signed instanceof Response) return signed
  if (!canManage(signed.org.role)) return new Response(null, { status: 403 })
  const { id } = await params
  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  if (!file || typeof file === 'string') return Response.json({ error: 'empty' }, { status: 400 })
  const result = await attachReceipt(
    signed.org.id,
    id,
    file.name,
    new Uint8Array(await file.arrayBuffer()),
  )
  if (result !== 'attached') return Response.json({ error: result }, { status: STATUS[result] })
  const expense = await getExpense(services().db, signed.org.id, id)
  await audit('attach_receipt', { id, name: expense?.description ?? null })
  return Response.json({ ok: true })
}

/** "Remove receipt". Owners and admins only. */
export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const signed = await signedInOrg()
  if (signed instanceof Response) return signed
  if (!canManage(signed.org.role)) return new Response(null, { status: 403 })
  const { id } = await params
  const expense = await getExpense(services().db, signed.org.id, id)
  if (!expense || !(await removeReceipt(signed.org.id, id)))
    return Response.json({ error: 'notFound' }, { status: 404 })
  await audit('remove_receipt', { id, name: expense.description })
  return Response.json({ ok: true })
}
