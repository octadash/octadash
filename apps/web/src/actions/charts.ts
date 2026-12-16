'use server'

import { getChart, moveChart } from '@octadash/db'
import { chartInputOf } from '@octadash/db/chart-rules'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { removeChart, saveChart } from '@/server/charts'
import { services } from '@/server/context'
import { requireOperator } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

async function productOf(slug: string) {
  const { org, user } = await requireOperator()
  const project = await getProjectBySlug(services().db, org.id, slug)
  return project ? { org, user, project } : null
}

function refresh(slug: string) {
  revalidatePath(`/p/${slug}/usage`)
  revalidatePath('/all', 'layout')
  revalidatePath('/g', 'layout')
}

/** "Save as chart" on an event or a metric, and "Edit" on a saved chart. Anyone but a viewer. */
export async function saveChartAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('charts.errors')
  const found = await productOf(text(formData.get('slug')))
  if (!found) return { error: t('notFound') }
  let filters: unknown = []
  try {
    filters = JSON.parse(text(formData.get('filters')) || '[]')
  } catch {
    filters = []
  }
  const input = chartInputOf({
    name: formData.get('name'),
    source: formData.get('source'),
    subject: formData.get('subject'),
    measure: formData.get('measure'),
    property: formData.get('property'),
    filters,
    by: formData.get('by'),
    display: formData.get('display'),
    period: formData.get('period'),
    onOverview: formData.get('onOverview'),
    onTv: formData.get('onTv'),
  })
  const id = text(formData.get('id')) || null
  const result = await saveChart(
    found.org.id,
    found.project.id,
    input,
    found.user.name?.trim() || found.user.email,
    id,
  )
  if (!result.ok) return { error: t(result.error) }
  await audit(
    'save_chart',
    { id: result.chart.id, name: result.chart.name, projectId: found.project.id },
    {
      source: input.source,
      subject: input.subject,
      measure: input.measure,
      display: input.display,
    },
  )
  refresh(found.project.slug)
  return { done: true }
}

export async function deleteChartAction(formData: FormData) {
  const found = await productOf(text(formData.get('slug')))
  if (!found) return
  const { db } = services()
  const chart = await getChart(db, found.org.id, text(formData.get('id')))
  if (!chart || chart.projectId !== found.project.id) return
  const removed = await removeChart(found.org.id, chart.id)
  if (removed) {
    await audit('delete_chart', { id: chart.id, name: chart.name, projectId: found.project.id })
  }
  refresh(found.project.slug)
}

/** The arrows on a saved chart: one place up or down in the product's list. */
export async function moveChartAction(formData: FormData) {
  const found = await productOf(text(formData.get('slug')))
  if (!found) return
  const { db } = services()
  const id = text(formData.get('id'))
  const chart = await getChart(db, found.org.id, id)
  if (!chart || chart.projectId !== found.project.id) return
  const direction = formData.get('direction') === 'up' ? 'up' : 'down'
  if (await moveChart(db, found.org.id, id, direction)) {
    await audit('move_chart', { id, name: chart.name, projectId: found.project.id }, { direction })
  }
  refresh(found.project.slug)
}
