'use server'

import { createApiToken, deleteArtifactBundle, getProjectBySlug } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'

/**
 * A token for the build to upload source maps: write on Errors and nothing
 * else, named after the product. Shown once; it stays in Settings, API tokens,
 * where it can be revoked.
 */
export async function createSourceMapTokenAction(slug: string): Promise<{ token: string }> {
  const { org, user } = await requireManager()
  const { db } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) throw new Error('Product not found.')
  const t = await getTranslations('errorsSetup.sourceMaps')
  const token = await createApiToken(db, org.id, user.id, t('tokenName', { name: project.name }), {
    levels: { errors: 'write' },
    delete: [],
  })
  revalidatePath('/settings/api-tokens')
  return { token }
}

/** Removes an upload from the list and from the lookups; its files go within the hour. */
export async function deleteSourceMapAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  await deleteArtifactBundle(services().db, org.id, String(formData.get('id') ?? ''))
  revalidatePath(`/p/${String(formData.get('slug') ?? '')}/errors/setup`)
  return { done: true }
}
