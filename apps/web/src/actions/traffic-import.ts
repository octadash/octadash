'use server'

import { getTrafficImport } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireOperator } from '@/server/session'
import { removeImport } from '@/server/traffic-import'
import { getProjectBySlug } from '@/server/visible'

/** "Delete" on an import of Set up Traffic: its numbers leave Traffic at once. */
export async function deleteTrafficImportAction(formData: FormData) {
  const { org } = await requireOperator()
  const { db } = services()
  const project = await getProjectBySlug(db, org.id, String(formData.get('slug') ?? ''))
  if (!project) return
  const item = await getTrafficImport(db, org.id, String(formData.get('id') ?? ''))
  if (!item || item.projectId !== project.id) return
  await removeImport(org.id, item)
  await audit(
    'delete_traffic_import',
    { id: item.id, name: item.fileName, projectId: project.id },
    { firstDay: item.firstDay, lastDay: item.lastDay },
  )
  revalidatePath(`/p/${project.slug}/traffic`, 'layout')
  revalidatePath('/all/traffic')
}
