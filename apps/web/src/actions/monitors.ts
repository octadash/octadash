'use server'

import { normalizeUrl } from '@octadash/core'
import {
  cleanRunbook,
  createMonitor,
  deleteMonitor,
  dismissSameServer,
  getMonitor,
  getOrganizationSettings,
  isSlowMs,
  type MonitorKind,
  setMonitorUsers,
  setProjectArea,
  slowKind,
  updateMonitor,
} from '@octadash/db'
import {
  checkDns,
  checkPing,
  checkPort,
  checkUrl,
  dnsTarget,
  isValidSchedule,
  partLabel,
  pingTarget,
  portTarget,
  readStatusParts,
} from '@octadash/uptime'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { describeFailure } from '@/lib/monitors'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

const monitorSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['site', 'health', 'heartbeat', 'tcp', 'udp', 'status', 'dns', 'ping']),
  url: z.string().trim().max(2000).optional().default(''),
  /** TCP and UDP. */
  host: z.string().trim().max(260).optional().default(''),
  port: z.string().trim().max(5).optional().default(''),
  /** DNS: the record type asked for. */
  recordType: z.string().trim().max(10).optional().default('A'),
  payload: z.string().max(2000).optional().default(''),
  /** Text the answer must contain, or with keywordMode "absent" must not. */
  keyword: z.string().max(200).optional().default(''),
  keywordMode: z.enum(['contains', 'absent']).optional().default('contains'),
  interval: z.coerce.number().int().min(30).max(86_400),
  timeout: z.coerce.number().int().min(1).max(30).optional().default(10),
  grace: z.coerce.number().int().min(0).max(86_400).optional().default(0),
  /** Heartbeats: every interval, every day at a time, or a cron expression. */
  expect: z.enum(['interval', 'daily', 'cron']).optional().default('interval'),
  at: z
    .string()
    .regex(/^([01]?\d|2[0-3]):[0-5]\d$/)
    .optional(),
  cron: z.string().trim().max(120).optional(),
  token: z.string().optional(),
  /** The source of the product this monitor checks; empty for none. */
  source: z.string().optional().default(''),
  /** What to do when it goes down. */
  runbook: z.string().max(5000).optional().default(''),
  slow: z.string().optional().default(''),
})

/** "https://pagebird.com/x" pasted in a DNS name field reads as "pagebird.com". */
function hostOf(value: string): string {
  const trimmed = value.trim()
  try {
    return /^[a-z]+:\/\//i.test(trimmed) ? new URL(trimmed).hostname : trimmed
  } catch {
    return trimmed
  }
}

/** The products ticked under "Products that use it". */
function usedByOf(formData: FormData): string[] {
  return formData
    .getAll('usedBy')
    .map(String)
    .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
}

async function parse(formData: FormData, timeZone: string) {
  const t = await getTranslations('errors')
  const parsed = monitorSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) {
    const nameIssue = parsed.error.issues.some((issue) => issue.path[0] === 'name')
    return { error: nameIssue ? t('monitorName') : t('checkFields') } as const
  }
  const { name, kind, interval, grace, timeout, expect } = parsed.data
  const port = kind === 'tcp' || kind === 'udp'
  let url: string | null = null
  if (port) {
    url = portTarget(kind, parsed.data.host, Number(parsed.data.port))
    if (!url) return { error: t('invalidPort') } as const
  } else if (kind === 'ping') {
    url = pingTarget(hostOf(parsed.data.host))
    if (!url) return { error: t('invalidHost') } as const
  } else if (kind === 'dns') {
    url = dnsTarget(hostOf(parsed.data.host), parsed.data.recordType)
    if (!url) return { error: t('invalidDnsName') } as const
  } else if (kind !== 'heartbeat') {
    url = normalizeUrl(parsed.data.url)
    if (!url || !/^https?:\/\//.test(url)) return { error: t('invalidUrl') } as const
  }
  // A status page is read whole; there is no text to look for.
  const keyword =
    kind === 'heartbeat' || kind === 'status' || kind === 'ping' ? '' : parsed.data.keyword.trim()
  let schedule: string | null = null
  if (kind === 'heartbeat' && expect === 'daily') {
    if (!parsed.data.at) return { error: t('checkFields') } as const
    const [hour, minute] = parsed.data.at.split(':').map(Number)
    schedule = `${minute} ${hour} * * *`
  } else if (kind === 'heartbeat' && expect === 'cron') {
    const cron = parsed.data.cron ?? ''
    if (!isValidSchedule(cron, timeZone)) return { error: t('invalidCron') } as const
    schedule = cron.replace(/\s+/g, ' ')
  }
  const runbook = cleanRunbook(parsed.data.runbook)
  if (runbook === undefined) return { error: t('runbookLong') } as const
  return {
    value: {
      name,
      kind: kind as MonitorKind,
      url,
      intervalSeconds: schedule ? 86_400 : interval,
      graceSeconds: kind === 'heartbeat' ? grace : 0,
      timeoutSeconds: timeout,
      schedule,
      payload: port && parsed.data.payload.trim() ? parsed.data.payload : null,
      keyword: keyword || null,
      keywordAbsent: !port && !!keyword && parsed.data.keywordMode === 'absent',
      heartbeatToken: parsed.data.token,
      sourceId: parsed.data.source || null,
      runbook,
      // Empty: no slow line. Only pages and /health have one.
      slowMs:
        slowKind(kind) && isSlowMs(Number(parsed.data.slow)) ? Number(parsed.data.slow) : null,
      // Status pages: the parts chosen, one `statusPart` field each; none for the whole page.
      statusParts: kind === 'status' ? formData.getAll('statusPart').map(String) : [],
    },
  } as const
}

export async function createMonitorAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org } = await requireManager()
  const { db } = services()
  const settings = await getOrganizationSettings(db, org.id)
  const input = await parse(formData, settings.timeZone)
  if ('error' in input) return { error: input.error }
  const project = await getProjectBySlug(db, org.id, String(formData.get('slug') ?? ''))
  if (!project) return { error: t('notFound') }
  const monitor = await createMonitor(db, org.id, project.id, input.value)
  if (!monitor) return { error: t('notFound') }
  const usedBy =
    monitor.kind === 'status'
      ? await setMonitorUsers(db, org.id, monitor.id, usedByOf(formData))
      : []
  await setProjectArea(db, org.id, project.id, 'uptime', 'set_up')
  const { heartbeatToken: _secret, ...detail } = input.value
  await audit(
    'create_monitor',
    { id: monitor.id, name: monitor.name, projectId: project.id },
    usedBy.length > 0 ? { ...detail, usedBy } : detail,
  )
  revalidatePath('/', 'layout')
  // A heartbeat stays in view until its first call arrives.
  redirect(
    monitor.kind === 'heartbeat'
      ? `/p/${project.slug}/uptime/${monitor.id}/edit?added=1`
      : `/p/${project.slug}/uptime`,
  )
}

export async function updateMonitorAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org } = await requireManager()
  const { db } = services()
  const current = await getMonitor(db, org.id, String(formData.get('monitorId') ?? ''))
  if (!current) return { error: t('notFound') }
  // The kind is fixed at creation; the form sends it only to pick the fields.
  formData.set('kind', current.kind)
  const settings = await getOrganizationSettings(db, org.id)
  const input = await parse(formData, settings.timeZone)
  if ('error' in input) return { error: input.error }
  const { heartbeatToken: _token, kind: _kind, ...changes } = input.value
  await updateMonitor(db, org.id, current.id, changes)
  const usedBy =
    current.kind === 'status'
      ? await setMonitorUsers(db, org.id, current.id, usedByOf(formData))
      : undefined
  await audit(
    'update_monitor',
    { id: current.id, name: changes.name, projectId: current.project_id },
    usedBy ? { ...changes, usedBy } : changes,
  )
  revalidatePath('/', 'layout')
  const project = await services()
    .db.selectFrom('project')
    .select('slug')
    .where('id', '=', current.project_id)
    .executeTakeFirst()
  redirect(`/p/${project?.slug ?? ''}/uptime`)
}

export type CheckNowState = { ok: boolean; text: string } | undefined

/**
 * "Check now": one real check of the address before saving, with what the
 * worker will see (status, time, certificate, http to https).
 */
export async function checkNowAction(_: CheckNowState, formData: FormData): Promise<CheckNowState> {
  await requireManager()
  const t = await getTranslations('monitorForm')
  const tu = await getTranslations('uptime')
  const { env } = services()
  const kind = String(formData.get('kind') ?? '')
  const timeout = Math.min(30, Math.max(1, Number(formData.get('timeout')) || 10))
  const keyword = String(formData.get('keyword') ?? '').trim()
  if (kind === 'ping') {
    const target = pingTarget(hostOf(String(formData.get('host') ?? '')))
    if (!target) return { ok: false, text: (await getTranslations('errors'))('invalidHost') }
    const result = await checkPing(target, {
      timeoutMs: timeout * 1000,
      allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE,
    })
    return {
      ok: result.up,
      text: result.up
        ? t('checkPingOk', { ms: result.durationMs ?? 0, ip: result.ip ?? '' })
        : t('checkFailed', {
            reason: describeFailure(result.error ?? 'unknown', (key, values) =>
              tu(`failure.${key}`, values),
            ),
          }),
    }
  }
  if (kind === 'dns') {
    const target = dnsTarget(
      hostOf(String(formData.get('host') ?? '')),
      String(formData.get('recordType') ?? 'A'),
    )
    if (!target) return { ok: false, text: (await getTranslations('errors'))('invalidDnsName') }
    const result = await checkDns(target, { timeoutMs: timeout * 1000, expected: keyword || null })
    const records = result.records.slice(0, 5).join(', ').slice(0, 200)
    return {
      ok: result.up,
      text: result.up
        ? t('checkDnsOk', { ms: result.durationMs ?? 0, records })
        : [
            t('checkFailed', {
              reason: describeFailure(result.error ?? 'unknown', (key, values) =>
                tu(`failure.${key}`, values),
              ),
            }),
            records,
          ]
            .filter(Boolean)
            .join(' · '),
    }
  }
  if (kind === 'tcp' || kind === 'udp') {
    const target = portTarget(
      kind,
      String(formData.get('host') ?? ''),
      Number(formData.get('port') ?? ''),
    )
    if (!target) return { ok: false, text: (await getTranslations('errors'))('invalidPort') }
    const result = await checkPort(target, {
      timeoutMs: timeout * 1000,
      payload: String(formData.get('payload') ?? '') || null,
      keyword: keyword || null,
      allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE,
    })
    const reply = result.answer?.body.trim().split('\n')[0]?.slice(0, 120)
    return {
      ok: result.up,
      text: result.up
        ? t('checkPortOk', { ms: result.durationMs ?? 0 })
        : [
            t('checkFailed', {
              reason: describeFailure(result.error ?? 'unknown', (key, values) =>
                tu(`failure.${key}`, values),
              ),
            }),
            reply,
          ]
            .filter(Boolean)
            .join(' · '),
    }
  }
  const url = normalizeUrl(String(formData.get('url') ?? ''))
  if (!url || !/^https?:\/\//.test(url)) {
    return { ok: false, text: (await getTranslations('errors'))('invalidUrl') }
  }
  if (kind === 'status') {
    const result = await checkUrl(url, {
      kind: 'status',
      timeoutMs: timeout * 1000,
      allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE,
      statusParts: formData.getAll('statusPart').map(String),
    })
    const said = providerSaid(result.answer?.body)
    const reason = describeFailure(result.error ?? 'unknown', (key, values) =>
      tu(`failure.${key}`, values),
    )
    return {
      ok: result.up,
      text: [
        result.up
          ? t('checkStatusOk', { ms: result.durationMs ?? 0 })
          : t('checkFailed', { reason }),
        said,
      ]
        .filter(Boolean)
        .join(' · '),
    }
  }
  const result = await checkUrl(url, {
    kind: kind === 'health' ? 'health' : 'site',
    timeoutMs: timeout * 1000,
    deep: true,
    allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE,
    keyword: keyword ? { text: keyword, absent: formData.get('keywordMode') === 'absent' } : null,
  })
  const parts: string[] = []
  if (result.up && result.status !== null) {
    parts.push(t('checkOk', { status: statusText(result.status), ms: result.durationMs ?? 0 }))
  } else {
    parts.push(
      t('checkFailed', {
        reason: describeFailure(result.error ?? 'unknown', (key, values) =>
          tu(`failure.${key}`, values),
        ),
      }),
    )
  }
  if (result.tls) {
    parts.push(
      result.tls.trusted ? t('certValid', { days: result.tls.daysLeft }) : t('certUntrusted'),
    )
  }
  if (result.httpsRedirect !== null) {
    parts.push(result.httpsRedirect ? t('httpsRedirect') : t('noHttpsRedirect'))
  }
  return { ok: result.up, text: parts.join(' · ') }
}

/** What a provider's status page said when it was not all good: its own words. */
function providerSaid(body: string | undefined) {
  if (!body) return null
  try {
    const read = JSON.parse(body) as { description?: unknown }
    return typeof read.description === 'string' && read.description ? read.description : null
  } catch {
    return null
  }
}

/** "200 OK", "301 Moved Permanently": the code with its usual name when known. */
function statusText(status: number) {
  const names: Record<number, string> = {
    200: 'OK',
    201: 'Created',
    202: 'Accepted',
    204: 'No Content',
  }
  return names[status] ? `${status} ${names[status]}` : String(status)
}

export async function pauseMonitorAction(formData: FormData) {
  const { org } = await requireManager()
  const { db } = services()
  const current = await getMonitor(db, org.id, String(formData.get('monitorId') ?? ''))
  if (!current) return
  await updateMonitor(db, org.id, current.id, {
    name: current.name,
    url: current.url,
    intervalSeconds: current.interval_seconds,
    graceSeconds: current.grace_seconds,
    paused: formData.get('paused') === 'true',
  })
  await audit(formData.get('paused') === 'true' ? 'pause_monitor' : 'resume_monitor', {
    id: current.id,
    name: current.name,
    projectId: current.project_id,
  })
  revalidatePath('/', 'layout')
}

/** The X on the "same server as Octadash" notice: closed for these monitors. */
export async function dismissSameServerAction(formData: FormData) {
  const { org } = await requireManager()
  const ids = formData.getAll('monitorId').map(String).filter(Boolean)
  await dismissSameServer(services().db, org.id, ids)
  revalidatePath('/', 'layout')
}

export async function deleteMonitorAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const { db } = services()
  const current = await getMonitor(db, org.id, String(formData.get('monitorId') ?? ''))
  if (current) {
    await deleteMonitor(db, org.id, current.id)
    await audit('delete_monitor', {
      id: current.id,
      name: current.name,
      projectId: current.project_id,
    })
  }
  revalidatePath('/', 'layout')
  const back = String(formData.get('back') ?? '')
  if (back.startsWith('/') && !back.startsWith('//')) redirect(back)
  return { done: true }
}

export type StatusPartsState =
  | { parts: { label: string; name: string; group: string | null; status: string }[] }
  | { error: string }

/** Every part a status page lists, for "Only some parts". */
export async function statusPartsAction(address: string): Promise<StatusPartsState> {
  await requireManager()
  const { env } = services()
  const url = normalizeUrl(address)
  if (!url || !/^https?:\/\//.test(url)) {
    return { error: (await getTranslations('errors'))('invalidUrl') }
  }
  const read = await readStatusParts(url, { allowPrivate: env.OCTADASH_UPTIME_ALLOW_PRIVATE })
  if (!read) return { error: (await getTranslations('monitorForm'))('parts.failed') }
  return { parts: read.parts.map((part) => ({ label: partLabel(part), ...part })) }
}
