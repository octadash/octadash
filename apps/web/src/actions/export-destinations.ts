'use server'

import {
  cancelExportBackfill,
  deleteExportDestination,
  getExportDestination,
  requestExportBackfill,
  saveExportDestination,
  setExportDestinationEnabled,
} from '@octadash/db'
import type { ExportDestinationType } from '@octadash/integrations'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import {
  backfillStart,
  readDraft,
  savedConfig,
  testDestination,
} from '@/server/export-destinations'
import { requireManager } from '@/server/session'

const PAGE = '/settings/export'
const FIELDS = [
  'url',
  'secret',
  'endpoint',
  'bucket',
  'region',
  'prefix',
  'accessKeyId',
  'secretAccessKey',
]

/**
 * Saves a continuous export destination, or with intent "test" delivers a
 * test with the form as it is, before anything is saved. Owners and admins
 * only: it sends the organization's data out.
 */
export async function saveExportDestinationAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('exportDestinations')
  const { org, user } = await requireManager()
  const { db } = services()
  const id = String(formData.get('id') ?? '')
  const current = id ? await getExportDestination(db, org.id, id) : null
  if (id && !current) return { error: t('errors.notFound') }

  const read = await readDraft(
    org.id,
    {
      name: String(formData.get('name') ?? ''),
      type: String(formData.get('type') ?? 'webhook') as ExportDestinationType,
      kinds: formData.getAll('kinds').map(String),
      products: formData.get('scope') === 'chosen' ? formData.getAll('products').map(String) : [],
      format: formData.get('format') === 'csv' ? 'csv' : 'ndjson',
      everyMinutes: Number(formData.get('everyMinutes') ?? 0),
      fields: Object.fromEntries(
        FIELDS.map((key) => [key, String(formData.get(`field.${key}`) ?? '')]),
      ),
      enabled: current?.enabled ?? true,
    },
    current ?? undefined,
  )
  if (!read.ok) {
    if (read.problem === 'fields') {
      return {
        error: t('errors.fields', {
          fields: read.fields.map((key) => t(`fields.${key}` as 'fields.url')).join(', '),
        }),
      }
    }
    return { error: t(`errors.${read.problem === 'product' ? 'products' : read.problem}`) }
  }
  if (formData.get('scope') === 'chosen' && !read.input.projectIds) {
    return { error: t('errors.products') }
  }

  if (formData.get('intent') === 'test') {
    const failed = await testDestination(read.input.type, read.config)
    return {
      notice: failed
        ? { ok: false, text: failed }
        : { ok: true, text: t(read.input.type === 'webhook' ? 'testWebhookOk' : 'testS3Ok') },
    }
  }

  const savedId = await saveExportDestination(db, org.id, read.input, {
    id: current?.id,
    createdBy: user.id,
  })
  await audit(
    current ? 'update_export' : 'create_export',
    { id: savedId, name: read.input.name },
    { type: read.input.type, kinds: read.input.kinds, everyMinutes: read.input.everyMinutes },
  )
  revalidatePath(PAGE)
  return { done: true }
}

export async function toggleExportDestinationAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireManager()
  const { db } = services()
  const id = String(formData.get('id') ?? '')
  const enabled = formData.get('enabled') === 'true'
  const destination = await getExportDestination(db, org.id, id)
  if (destination && (await setExportDestinationEnabled(db, org.id, id, enabled)))
    await audit('update_export', { id, name: destination.name }, { enabled })
  revalidatePath(PAGE)
  return { done: true }
}

export async function deleteExportDestinationAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireManager()
  const { db } = services()
  const id = String(formData.get('id') ?? '')
  const destination = await getExportDestination(db, org.id, id)
  if (destination && (await deleteExportDestination(db, org.id, id)))
    await audit('delete_export', { id, name: destination.name })
  revalidatePath(PAGE)
  return { done: true }
}

/** Delivers a test through a saved destination. */
export async function testExportDestinationAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('exportDestinations')
  const { org } = await requireManager()
  const destination = await getExportDestination(
    services().db,
    org.id,
    String(formData.get('id') ?? ''),
  )
  if (!destination) return { error: t('errors.notFound') }
  const failed = await testDestination(destination.type, savedConfig(destination))
  await audit('test_export', { id: destination.id, name: destination.name }, { ok: !failed })
  return {
    notice: failed
      ? { ok: false, text: failed }
      : { ok: true, text: t(destination.type === 'webhook' ? 'testWebhookOk' : 'testS3Ok') },
  }
}

/**
 * Sends a destination the past from a chosen day (a backfill), or with intent
 * "stop" stops one that is going. Only rows written before the destination
 * began go: the rest it already sent.
 */
export async function backfillExportDestinationAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('exportDestinations')
  const { org } = await requireManager()
  const { db } = services()
  const destination = await getExportDestination(db, org.id, String(formData.get('id') ?? ''))
  if (!destination) return { error: t('errors.notFound') }
  if (formData.get('intent') === 'stop') {
    if (await cancelExportBackfill(db, org.id, destination.id))
      await audit(
        'update_export',
        { id: destination.id, name: destination.name },
        { backfill: 'stopped' },
      )
    revalidatePath(PAGE)
    return { done: true }
  }
  const from = backfillStart(String(formData.get('from') ?? ''))
  if (!from) return { error: t('backfill.badDate') }
  await requestExportBackfill(db, org.id, destination.id, from)
  await audit(
    'update_export',
    { id: destination.id, name: destination.name },
    { backfillFrom: from.toISOString().slice(0, 10) },
  )
  revalidatePath(PAGE)
  return { done: true }
}
