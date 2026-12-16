'use server'

import { isArea, setProjectArea } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

async function setArea(formData: FormData, state: 'dismissed' | null) {
  const { org } = await requireManager()
  const slug = String(formData.get('slug') ?? '')
  const area = String(formData.get('area') ?? '')
  if (!isArea(area)) return
  const { db } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) return
  await setProjectArea(db, org.id, project.id, area, state)
  await audit(
    'set_area',
    { id: project.id, name: project.name, projectId: project.id },
    { area, use: state !== 'dismissed' },
  )
  revalidatePath(`/p/${project.slug}`, 'layout')
}

/** "I won't use this": the card moves to "Also available for this product". */
export async function dismissAreaAction(formData: FormData) {
  await setArea(formData, 'dismissed')
}

/** "Use again": the area goes back to "not set up". */
export async function restoreAreaAction(formData: FormData) {
  await setArea(formData, null)
}
