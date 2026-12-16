import { listChartNotes } from '@octadash/db'
import { services } from './context'

export interface NoteMark {
  id: string
  at: Date
  /** The note, with its product in front when the chart shows several. */
  label: string
  text: string
  /** Null: a note for every product. */
  projectId: string | null
}

/** The chart notes of some products (and those for every product) in a period. */
export async function noteMarks(
  orgId: string,
  products: { id: string; name: string }[],
  from: Date,
  to: Date,
  options: { withProduct?: boolean } = {},
): Promise<NoteMark[]> {
  const nameOf = new Map(products.map((p) => [p.id, p.name]))
  const notes = await listChartNotes(
    services().db,
    orgId,
    products.map((p) => p.id),
    from,
    to,
  ).catch(() => [])
  return notes.map((n) => {
    const product = n.projectId ? (nameOf.get(n.projectId) ?? '') : ''
    return {
      id: n.id,
      at: n.at,
      text: n.text,
      projectId: n.projectId,
      label: options.withProduct && product ? `${product}: ${n.text}` : n.text,
    }
  })
}
