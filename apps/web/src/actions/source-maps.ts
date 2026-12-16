'use server'

import { createApiToken, deleteArtifactBundle, getOrganizationSettings } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getFormatter, getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

/**
 * A token for the build to upload source maps: write on Errors and nothing
 * else, named after the product and the day it was made. Shown once; it stays
 * in Settings, API tokens, where it can be revoked.
 */
export async function createSourceMapTokenAction(slug: string): Promise<{ token: string }> {
  const { org, user } = await requireManager()
  const { db } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) throw new Error('Product not found.')
  const [t, format, settings] = await Promise.all([
    getTranslations('errorsSetup.sourceMaps'),
    getFormatter(),
    getOrganizationSettings(db, org.id),
  ])
  const name = t('tokenName', {
    name: project.name,
    date: format.dateTime(new Date(), { dateStyle: 'medium', timeZone: settings.timeZone }),
  })
  const token = await createApiToken(db, org.id, user.id, name, {
    levels: { errors: 'write' },
    delete: [],
  })
  await audit('create_source_map_token', { name, projectId: project.id })
  revalidatePath('/settings/api-tokens')
  return { token }
}

/** Removes an upload from the list and from the lookups; its files go within the hour. */
export async function deleteSourceMapAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = String(formData.get('id') ?? '')
  await deleteArtifactBundle(services().db, org.id, id)
  await audit('delete_source_map', { id })
  revalidatePath(`/p/${String(formData.get('slug') ?? '')}/errors/setup`)
  return { done: true }
}
