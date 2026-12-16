'use server'

import {
  addStatusUpdate,
  createStatusIncident,
  createStatusPage,
  deleteStatusIncident,
  deleteStatusPage,
  deleteStatusSubscriber,
  getIncident,
  listChannels,
  STATUS_BODY_MAX,
  STATUS_DOMAIN,
  STATUS_IMPACTS,
  STATUS_LOCALES,
  STATUS_SLUG,
  STATUS_STATES,
  STATUS_TITLE_MAX,
  type StatusImpact,
  type StatusPageLocale,
  type StatusState,
  setStatusComponents,
  setStatusEmailChannel,
  updateStatusPage,
} from '@octadash/db'
import { isEmailIntegration } from '@octadash/integrations'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager, requireOperator } from '@/server/session'
import { forgetPublicStatus, incidentPagesFor } from '@/server/status-page'

const text = (formData: FormData, name: string) => String(formData.get(name) ?? '').trim()
const oneOf = <T extends string>(list: readonly T[], value: string): T | null =>
  (list as readonly string[]).includes(value) ? (value as T) : null

/** A page for a product (`p:<id>`) or a group (`g:<id>`); opens it to finish. */
export async function createStatusPageAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('statusPages.errors')
  const { org } = await requireManager()
  const title = text(formData, 'title')
  if (!title || title.length > 100) return { error: t('title') }
  const [kind, id] = text(formData, 'scope').split(':')
  if (!id || (kind !== 'p' && kind !== 'g')) return { error: t('scope') }
  const locale = oneOf<StatusPageLocale>(STATUS_LOCALES, text(formData, 'locale')) ?? 'en'
  const pageId = await createStatusPage(services().db, org.id, {
    title,
    scope: kind === 'p' ? { projectId: id } : { groupId: id },
    locale,
  })
  if (!pageId) return { error: t('scope') }
  await audit('save_status_page', { id: pageId, name: title }, { locale })
  forgetPublicStatus()
  revalidatePath('/settings/status-pages')
  redirect(`/settings/status-pages/${pageId}`)
}

/** Texts, address, domain and whether the page is public. */
export async function saveStatusPageAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('statusPages.errors')
  const { org } = await requireManager()
  const id = text(formData, 'pageId')
  const title = text(formData, 'title')
  if (!title || title.length > 100) return { error: t('title') }
  const intro = text(formData, 'intro')
  if (intro.length > 1000) return { error: t('intro') }
  const slug = text(formData, 'slug').toLowerCase()
  if (!STATUS_SLUG.test(slug)) return { error: t('slug') }
  const domain = text(formData, 'domain')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
  if (domain && !STATUS_DOMAIN.test(domain)) return { error: t('domain') }
  const panelHost = new URL(services().env.OCTADASH_URL).hostname
  if (domain && domain === panelHost) return { error: t('domainPanel') }
  const result = await updateStatusPage(services().db, org.id, id, {
    title,
    intro: intro || null,
    locale: oneOf<StatusPageLocale>(STATUS_LOCALES, text(formData, 'locale')) ?? 'en',
    slug,
    domain: domain || null,
    published: formData.get('published') === 'on',
  })
  if (result === 'missing') return { error: t('notFound') }
  if (result === 'slug') return { error: t('slugTaken') }
  if (result === 'domain') return { error: t('domainTaken') }
  await audit(
    'save_status_page',
    { id, name: title },
    { slug, domain: domain || null, published: formData.get('published') === 'on' },
  )
  forgetPublicStatus()
  revalidatePath('/settings/status-pages', 'layout')
  return { done: true }
}

/** The monitors shown, renamed and in sections, in the order of the form. */
export async function saveStatusComponentsAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('statusPages.errors')
  const { org } = await requireManager()
  const id = text(formData, 'pageId')
  const monitorIds = formData.getAll('monitor').map(String)
  const components = monitorIds
    .filter((monitorId) => formData.get(`show:${monitorId}`) === 'on')
    .map((monitorId) => ({
      monitorId,
      name: text(formData, `name:${monitorId}`),
      section: text(formData, `section:${monitorId}`),
    }))
  if (components.some((c) => !c.name || c.name.length > 80 || c.section.length > 80))
    return { error: t('componentName') }
  if (!(await setStatusComponents(services().db, org.id, id, components)))
    return { error: t('notFound') }
  await audit('save_status_page', { id }, { components: components.length })
  forgetPublicStatus()
  revalidatePath(`/settings/status-pages/${id}`)
  return { done: true }
}

export async function deleteStatusPageAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  await deleteStatusPage(services().db, org.id, text(formData, 'pageId'))
  await audit('delete_status_page', { id: text(formData, 'pageId') })
  forgetPublicStatus()
  revalidatePath('/settings/status-pages', 'layout')
  redirect('/settings/status-pages')
}

function incidentText(formData: FormData, t: (key: string) => string) {
  const body = text(formData, 'body')
  if (!body || body.length > STATUS_BODY_MAX) return { error: t('body') } as const
  const state = oneOf<StatusState>(STATUS_STATES, text(formData, 'state'))
  if (!state) return { error: t('state') } as const
  return { body, state } as const
}

/**
 * Writes an incident on a page. Any member may: whoever is on an emergency
 * tells the customers, as they can take it.
 */
export async function createStatusIncidentAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('statusPages.errors')
  const { org, user, access } = await requireOperator()
  const title = text(formData, 'title')
  if (!title || title.length > STATUS_TITLE_MAX) return { error: t('incidentTitle') }
  const impact = oneOf<StatusImpact>(STATUS_IMPACTS, text(formData, 'impact'))
  if (!impact) return { error: t('impact') }
  const parsed = incidentText(formData, t)
  if ('error' in parsed) return { error: parsed.error }
  const pageId = text(formData, 'pageId')
  const emergencyId = text(formData, 'emergencyId')
  // Someone limited to some products writes only from an emergency they see,
  // on a page that shows that product.
  if (access !== null) {
    if (!/^[0-9a-f-]{36}$/.test(emergencyId)) return { error: t('notFound') }
    const incident = await getIncident(services().db, org.id, emergencyId)
    if (!incident || !access.includes(incident.project_id)) return { error: t('notFound') }
    const pages = await incidentPagesFor(org.id, incident.project_id)
    if (!pages.some((p) => p.id === pageId)) return { error: t('notFound') }
  }
  const id = await createStatusIncident(
    services().db,
    org.id,
    pageId,
    {
      title,
      impact,
      state: parsed.state,
      body: parsed.body,
      monitorIds: formData.getAll('affects').map(String),
      emergencyId: /^[0-9a-f-]{36}$/.test(emergencyId) ? emergencyId : null,
    },
    user.id,
  )
  if (!id) return { error: t('notFound') }
  await audit('post_status_update', { id, name: title }, { impact, state: parsed.state })
  forgetPublicStatus()
  revalidatePath(`/settings/status-pages/${pageId}`)
  return { done: true }
}

export async function addStatusUpdateAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('statusPages.errors')
  const { org, user, access } = await requireOperator()
  // Updates are written on the status pages' screen, which covers every product.
  if (access !== null) return { error: t('notFound') }
  const parsed = incidentText(formData, t)
  if ('error' in parsed) return { error: parsed.error }
  const ok = await addStatusUpdate(
    services().db,
    org.id,
    text(formData, 'incidentId'),
    parsed,
    user.id,
  )
  if (!ok) return { error: t('notFound') }
  await audit('post_status_update', { id: text(formData, 'incidentId') }, { state: parsed.state })
  forgetPublicStatus()
  revalidatePath('/settings/status-pages', 'layout')
  return { done: true }
}

export async function deleteStatusIncidentAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireManager()
  await deleteStatusIncident(services().db, org.id, text(formData, 'incidentId'))
  await audit('delete_status_incident', { id: text(formData, 'incidentId') })
  forgetPublicStatus()
  revalidatePath('/settings/status-pages', 'layout')
  return { done: true }
}

/** The email channel that writes to the page's subscribers; empty turns subscriptions off. */
export async function saveStatusEmailChannelAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('statusPages.errors')
  const { org } = await requireManager()
  const { db } = services()
  const pageId = text(formData, 'pageId')
  const channelId = text(formData, 'channel') || null
  if (channelId) {
    const channel = (await listChannels(db, org.id)).find((c) => c.id === channelId)
    if (!channel || !isEmailIntegration(channel.integration)) return { error: t('channel') }
  }
  if (!(await setStatusEmailChannel(db, org.id, pageId, channelId))) return { error: t('notFound') }
  await audit('save_status_page', { id: pageId }, { emailChannel: channelId })
  forgetPublicStatus()
  revalidatePath(`/settings/status-pages/${pageId}`)
  return { done: true }
}

export async function deleteStatusSubscriberAction(formData: FormData) {
  const { org } = await requireManager()
  const pageId = text(formData, 'pageId')
  const id = text(formData, 'subscriberId')
  if (await deleteStatusSubscriber(services().db, org.id, pageId, id)) {
    await audit('delete_status_subscriber', { id }, { page: pageId })
  }
  forgetPublicStatus()
  revalidatePath(`/settings/status-pages/${pageId}`)
}
