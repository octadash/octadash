'use server'

import { getMonitor, isSloTarget, setMonitorSlo, setProductSlo } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

/** Sets or removes the availability target of a product, or of one of its monitors. */
export async function setSloAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('sla.dialog')
  const { org } = await requireManager()
  const { db } = services()
  const project = await getProjectBySlug(db, org.id, String(formData.get('slug') ?? ''))
  if (!project) return { error: (await getTranslations('errors'))('notFound') }
  const clear = formData.get('clear') === '1'
  const raw = String(formData.get('target') ?? '')
    .trim()
    .replace(',', '.')
  const target = clear ? null : Number(raw)
  if (target !== null && (!raw || !isSloTarget(target))) return { error: t('invalid') }
  const monitorId = String(formData.get('monitor') ?? '')
  if (monitorId) {
    const monitor = await getMonitor(db, org.id, monitorId)
    if (!monitor || monitor.project_id !== project.id) {
      return { error: (await getTranslations('errors'))('notFound') }
    }
    await setMonitorSlo(db, org.id, monitor.id, target)
    await audit(
      'set_slo',
      { id: monitor.id, name: monitor.name, projectId: project.id },
      { target },
    )
  } else {
    await setProductSlo(db, org.id, project.id, target)
    await audit(
      'set_slo',
      { id: project.id, name: project.name, projectId: project.id },
      { target },
    )
  }
  revalidatePath('/', 'layout')
  return { done: true }
}
