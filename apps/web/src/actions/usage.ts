'use server'

import {
  addSourceArea,
  createSource,
  deleteFunnel,
  deleteSegment,
  deleteSurvey,
  erasePersonProfiles,
  getSegment,
  getSurvey,
  listFunnels,
  listKeyEvents,
  listSources,
  SURVEY_KINDS,
  SurveyError,
  saveFunnel,
  saveSegment,
  saveSurvey,
  segmentRuleOf,
  setActivation,
  setClickCapture,
  setKeyEvent,
  setNorthStar,
  setPersonProfiles,
  setProjectArea,
  setSignupEvent,
  setSurveyActive,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { parseSteps } from '@/lib/usage'
import { USAGE_SOURCE_PLATFORMS } from '@/lib/usage-setup'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager, requireOperator } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

async function productOf(slug: string, manager = true) {
  const { org, user } = manager ? await requireManager() : await requireOperator()
  const project = await getProjectBySlug(services().db, org.id, slug)
  return project ? { org, user, project } : null
}

const EVENT_NAME = /^[^\s].{0,199}$/

const sourceSchema = z.object({
  slug: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  platform: z.enum(USAGE_SOURCE_PLATFORMS),
})

/** "Add source" on Set up Product usage: a new source that sends events, with its own key. */
export async function addUsageSourceAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const parsed = sourceSchema.safeParse({
    slug: formData.get('slug'),
    name: formData.get('name'),
    platform: formData.get('platform'),
  })
  if (!parsed.success) return { error: t('checkFields') }
  const found = await productOf(parsed.data.slug)
  if (!found) return { error: t('notFound') }
  const { db } = services()
  const source = await createSource(db, found.org.id, found.project.id, {
    name: parsed.data.name,
    platform: parsed.data.platform,
    areas: ['usage'],
  })
  if (!source) return { error: t('notFound') }
  await setProjectArea(db, found.org.id, found.project.id, 'usage', 'set_up')
  await audit(
    'create_source',
    { id: source.id, name: parsed.data.name, projectId: found.project.id },
    { platform: parsed.data.platform, area: 'usage' },
  )
  revalidatePath(`/p/${found.project.slug}`, 'layout')
  redirect(`/p/${found.project.slug}/usage/setup?source=${source.id}`)
}

/** "Use for Product usage": a source that already sends page views sends events with the same key. */
export async function addUsageToSourceAction(formData: FormData) {
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return
  const id = String(formData.get('source') ?? '')
  const { db } = services()
  const sources = await listSources(db, found.org.id, found.project.id)
  if (!sources.some((s) => s.id === id)) return
  await addSourceArea(db, found.org.id, id, 'usage')
  await setProjectArea(db, found.org.id, found.project.id, 'usage', 'set_up')
  await audit('use_source_for_area', { id, projectId: found.project.id }, { area: 'usage' })
  revalidatePath(`/p/${found.project.slug}`, 'layout')
  redirect(`/p/${found.project.slug}/usage/setup?source=${id}`)
}

/**
 * Step 3 of Set up Product usage: the product's key events become the ones
 * checked, plus one typed by name for an event not seen yet.
 */
export async function saveKeyEventsAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return { error: t('notFound') }
  const { db } = services()
  const shown = formData.getAll('shown').map(String)
  const checked = new Set(formData.getAll('key').map(String))
  const typed = String(formData.get('new') ?? '').trim()
  if (typed) {
    if (!EVENT_NAME.test(typed)) return { error: t('checkFields') }
    checked.add(typed)
  }
  const current = await listKeyEvents(db, found.org.id, [found.project.id])
  for (const event of new Set([...shown, ...checked])) {
    if (!EVENT_NAME.test(event)) continue
    const key = checked.has(event)
    if (key === current.some((k) => k.event === event)) continue
    await setKeyEvent(db, found.org.id, found.project.id, event, key, found.user.id)
    await audit('set_key_event', { name: event, projectId: found.project.id }, { key })
  }
  await setProjectArea(db, found.org.id, found.project.id, 'usage', 'set_up')
  revalidatePath(`/p/${found.project.slug}`, 'layout')
  revalidatePath('/all/usage')
  return { done: true }
}

/** "Which event is your sign-up?": one event of the product, or empty for the known names. */
export async function saveSignupEventAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return { error: t('notFound') }
  const typed = String(formData.get('new') ?? '').trim()
  const event = typed || String(formData.get('event') ?? '').trim()
  if (event && !EVENT_NAME.test(event)) return { error: t('checkFields') }
  const { db } = services()
  await setSignupEvent(db, found.org.id, found.project.id, event || null)
  await audit(
    'set_signup_event',
    { id: found.project.id, name: found.project.name, projectId: found.project.id },
    { event: event || null },
  )
  revalidatePath(`/p/${found.project.slug}`, 'layout')
  revalidatePath('/all', 'layout')
  return { done: true }
}

const funnelSchema = z.object({
  slug: z.string().min(1),
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80),
  windowDays: z.coerce.number().int().min(1).max(90),
})

/** "New funnel" and editing one: a name, steps in order and the days to finish them. */
export async function saveFunnelAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('usageArea.funnel')
  const parsed = funnelSchema.safeParse({
    slug: formData.get('slug'),
    id: formData.get('id') || undefined,
    name: formData.get('name'),
    windowDays: formData.get('windowDays'),
  })
  const steps = parseSteps(String(formData.get('steps') ?? ''))
  if (!parsed.success) return { error: t('checkFields') }
  if (steps.length < 2) return { error: t('twoSteps') }
  const found = await productOf(parsed.data.slug, false)
  if (!found) return { error: t('notFound') }
  const { db } = services()
  if (parsed.data.id) {
    const own = await listFunnels(db, found.org.id, [found.project.id])
    if (!own.some((f) => f.id === parsed.data.id)) return { error: t('notFound') }
  }
  await saveFunnel(
    db,
    found.org.id,
    found.project.id,
    { name: parsed.data.name, steps, windowDays: parsed.data.windowDays },
    found.user.id,
    parsed.data.id,
  )
  await audit(
    'save_funnel',
    { id: parsed.data.id ?? null, name: parsed.data.name, projectId: found.project.id },
    { steps, windowDays: parsed.data.windowDays },
  )
  revalidatePath(`/p/${found.project.slug}/usage`)
  revalidatePath('/all/usage')
  return { done: true }
}

export async function deleteFunnelAction(formData: FormData) {
  const found = await productOf(String(formData.get('slug') ?? ''), false)
  if (!found) return
  const id = String(formData.get('id') ?? '')
  const funnel = (await listFunnels(services().db, found.org.id, [found.project.id])).find(
    (f) => f.id === id,
  )
  await deleteFunnel(services().db, found.org.id, id)
  if (funnel) await audit('delete_funnel', { id, name: funnel.name, projectId: found.project.id })
  revalidatePath(`/p/${found.project.slug}/usage`)
  revalidatePath('/all/usage')
}

/**
 * Person profiles on or off in one product. Off deletes the profiles kept, as
 * the confirmation says: off means Octadash keeps nothing about a person but
 * the hash of their id.
 */
export async function setPersonProfilesAction(formData: FormData): Promise<void> {
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return
  const on = formData.get('on') === 'true'
  const { db, clickhouse } = services()
  await setPersonProfiles(db, found.org.id, found.project.id, on)
  if (!on) await erasePersonProfiles(clickhouse, found.org.id, found.project.id)
  await audit(
    'set_person_profiles',
    { id: found.project.id, name: found.project.name, projectId: found.project.id },
    { on },
  )
  revalidatePath(`/p/${found.project.slug}`, 'layout')
}

/** Click capture on or off in one product. Off stops new clicks; those counted stay. */
export async function setClickCaptureAction(formData: FormData): Promise<void> {
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return
  const on = formData.get('on') === 'true'
  const { db } = services()
  await setClickCapture(db, found.org.id, found.project.id, on)
  await audit(
    'set_click_capture',
    { id: found.project.id, name: found.project.name, projectId: found.project.id },
    { on },
  )
  revalidatePath(`/p/${found.project.slug}`, 'layout')
}

/** "What counts as activation" and the days that make someone inactive, in one product. */
export async function saveActivationAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return { error: t('notFound') }
  const typed = String(formData.get('new') ?? '').trim()
  const event = typed || String(formData.get('event') ?? '').trim()
  const days = Number(formData.get('days'))
  if (event && !EVENT_NAME.test(event)) return { error: t('checkFields') }
  if (!Number.isInteger(days) || days < 1 || days > 90) return { error: t('checkFields') }
  const { db } = services()
  await setActivation(db, found.org.id, found.project.id, {
    event: event || null,
    inactiveDays: days,
  })
  await audit(
    'set_activation',
    { id: found.project.id, name: found.project.name, projectId: found.project.id },
    { event: event || null, inactiveDays: days },
  )
  revalidatePath(`/p/${found.project.slug}`, 'layout')
  return { done: true }
}

/** "New segment" and "Edit": a name and one rule, by what people did or by a property. */
export async function saveSegmentAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('segments')
  const found = await productOf(String(formData.get('slug') ?? ''), false)
  if (!found) return { error: t('notFound') }
  const kind = String(formData.get('kind') ?? '')
  const rule = segmentRuleOf({
    kind,
    event: formData.get('event'),
    days: formData.get('days'),
    times: formData.get('times') ?? undefined,
    property: formData.get('property'),
    op: formData.get('op'),
    value: formData.get('value') ?? '',
  })
  const name = String(formData.get('name') ?? '').trim()
  if (!name || !rule) return { error: t('checkFields') }
  const { db } = services()
  const id = String(formData.get('id') ?? '') || undefined
  if (id) {
    const own = await getSegment(db, found.org.id, id)
    if (!own || own.projectId !== found.project.id) return { error: t('notFound') }
  }
  await saveSegment(db, found.org.id, found.project.id, { name, rule }, found.user.id, id)
  await audit('save_segment', { id: id ?? null, name, projectId: found.project.id }, { rule })
  revalidatePath(`/p/${found.project.slug}/usage`, 'layout')
  return { done: true }
}

export async function deleteSegmentAction(formData: FormData) {
  const found = await productOf(String(formData.get('slug') ?? ''), false)
  if (!found) return
  const { db } = services()
  const id = String(formData.get('id') ?? '')
  const segment = await getSegment(db, found.org.id, id)
  if (!segment || segment.projectId !== found.project.id) return
  await deleteSegment(db, found.org.id, id)
  await audit('delete_segment', { id, name: segment.name, projectId: found.project.id })
  revalidatePath(`/p/${found.project.slug}/usage`, 'layout')
}

/** The North Star of one product: an event (or none) and whether it counts people or times. */
export async function saveNorthStarAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return { error: t('notFound') }
  const event = String(formData.get('event') ?? '').trim()
  if (event && !EVENT_NAME.test(event)) return { error: t('notFound') }
  const measure = formData.get('measure') === 'count' ? 'count' : 'people'
  await setNorthStar(services().db, found.org.id, found.project.id, {
    event: event || null,
    measure,
  })
  await audit(
    'set_north_star',
    { id: found.project.id, name: found.project.name, projectId: found.project.id },
    { event: event || null, measure },
  )
  revalidatePath(`/p/${found.project.slug}/usage`, 'layout')
  return { done: true }
}

/**
 * "New survey" and "Edit": its kind, the question, the options of a multiple
 * choice, the page and segment it is limited to and, for all but the feedback
 * button, the days after someone's first visit before it is asked. Owners and admins:
 * a survey shows on the product's own site.
 */
export async function saveSurveyAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('surveys')
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return { error: t('notFound') }
  const kind = SURVEY_KINDS.find((k) => k === formData.get('kind'))
  if (!kind) return { error: t('checkFields') }
  const question = String(formData.get('question') ?? '')
  const afterDays = Number(formData.get('afterDays') ?? 0)
  const active = formData.get('active') === 'on'
  const options = String(formData.get('options') ?? '').split('\n')
  const page = String(formData.get('page') ?? '')
  const segmentId = String(formData.get('segment') ?? '') || null
  const { db } = services()
  const id = String(formData.get('id') ?? '') || undefined
  if (id) {
    const own = await getSurvey(db, found.org.id, id)
    if (!own || own.projectId !== found.project.id) return { error: t('notFound') }
  }
  try {
    await saveSurvey(
      db,
      found.org.id,
      found.project.id,
      { kind, question, afterDays, active, options, page, segmentId },
      found.user.id,
      id,
    )
  } catch (err) {
    if (err instanceof SurveyError) {
      if (err.code === 'too_many') return { error: t('tooMany') }
      if (err.code === 'options' || err.code === 'page' || err.code === 'segment') {
        return { error: t(`errors.${err.code}`) }
      }
      return { error: t('checkFields') }
    }
    throw err
  }
  await audit(
    'save_survey',
    { id: id ?? null, name: question.slice(0, 80), projectId: found.project.id },
    { kind, afterDays, active, page: page.trim() || null, segmentId },
  )
  revalidatePath(`/p/${found.project.slug}/usage`, 'layout')
  return { done: true }
}

/** The switch on a survey: on shows it on the product's site, off stops it. */
export async function setSurveyActiveAction(formData: FormData): Promise<void> {
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return
  const { db } = services()
  const id = String(formData.get('id') ?? '')
  const survey = await getSurvey(db, found.org.id, id)
  if (!survey || survey.projectId !== found.project.id) return
  const active = formData.get('on') === 'true'
  await setSurveyActive(db, found.org.id, id, active)
  await audit(
    'save_survey',
    { id, name: survey.question.slice(0, 80), projectId: found.project.id },
    { active },
  )
  revalidatePath(`/p/${found.project.slug}/usage`, 'layout')
}

/** Deletes a survey; its answers stay in the product's events. */
export async function deleteSurveyAction(formData: FormData): Promise<void> {
  const found = await productOf(String(formData.get('slug') ?? ''))
  if (!found) return
  const { db } = services()
  const id = String(formData.get('id') ?? '')
  const survey = await getSurvey(db, found.org.id, id)
  if (!survey || survey.projectId !== found.project.id) return
  await deleteSurvey(db, found.org.id, id)
  await audit('delete_survey', {
    id,
    name: survey.question.slice(0, 80),
    projectId: found.project.id,
  })
  revalidatePath(`/p/${found.project.slug}/usage`, 'layout')
}
