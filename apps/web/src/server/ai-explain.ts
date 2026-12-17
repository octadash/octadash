import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  type AiSetting,
  compileLogQuery,
  currentRunbook,
  type ExplanationRow,
  errorRates,
  explanationSpend,
  failExplanation,
  finishExplanation,
  getAiSetting,
  insertAiCalls,
  issueHeads,
  listExplanations,
  listProductDeploys,
  logProblems,
  metricShifts,
  providerOutages,
  saveAiSetting,
  shiftBuckets,
  startExplanation,
  toClickHouseTime,
  traceEndpoints,
} from '@octadash/db'
import {
  AI_PROVIDERS,
  AiError,
  type AiProvider,
  type AskResult,
  askAi,
  DEFAULT_MODELS,
  EXPLANATION_SCHEMA,
  type ExplainEvidence,
  type Explanation,
  explainPrompt,
  explainSystem,
  parseExplanation,
} from '@octadash/integrations'
import {
  cutText,
  DEPLOYS_BEFORE_MS,
  EVIDENCE_AFTER_MS,
  EVIDENCE_BEFORE_MS,
  pickRequests,
  summarizeChecks,
  trimData,
} from '@/lib/ai-evidence'
import { services } from './context'
import { type Emergency, loadEmergency, type TimelineEntry } from './emergency'
import { tellLive } from './live'

/** Where a call reported by Octadash itself sits in `ai_calls` (no source sent it). */
const OWN_SOURCE = '00000000-0000-0000-0000-000000000000'

export interface AiSettingsView {
  configured: boolean
  provider: AiProvider
  model: string
  enabled: boolean
  updatedAt: Date | null
  /** Explanations since the first of this month (UTC) and what they cost. */
  month: { count: number; costMicros: number }
}

/** Settings › AI: what is set, never the key. */
export async function loadAiSettings(orgId: string, now = new Date()): Promise<AiSettingsView> {
  const { db } = services()
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const [setting, month] = await Promise.all([
    getAiSetting(db, orgId),
    explanationSpend(db, orgId, monthStart),
  ])
  return {
    configured: setting !== null,
    provider: setting?.provider ?? 'anthropic',
    model: setting?.model ?? DEFAULT_MODELS.anthropic,
    enabled: setting?.enabled ?? false,
    updatedAt: setting?.updatedAt ?? null,
    month,
  }
}

/** On only when a key is saved and someone turned it on. */
export async function aiReady(orgId: string): Promise<AiSetting | null> {
  const setting = await getAiSetting(services().db, orgId)
  return setting?.enabled ? setting : null
}

export const timelineText = (entry: TimelineEntry): string => {
  switch (entry.kind) {
    case 'firstFailure':
      return `First failed check: ${entry.reason}${entry.ms !== null ? ` after ${entry.ms} ms` : ''}`
    case 'opened':
      return entry.by ? 'A person opened it by hand' : 'Octadash opened it'
    case 'sameIp':
      return `${entry.product} · ${entry.name} failed too, on the same server address`
    case 'told':
      return `Message ${entry.event === 'open' ? 'sent' : 'that it ended sent'} to ${entry.channels.length} channel(s)`
    case 'took':
      return 'A person took it'
    case 'note':
      return `A person wrote: ${cutText(entry.body, 300)}`
    case 'closed':
      return `A person closed it: ${cutText(entry.body, 300)}`
    case 'resolved':
      return 'It ended on its own'
    case 'paged':
      return `Escalation step ${entry.step} told ${entry.to.length} person(s) or channel(s)`
    case 'escalated':
      return `Nobody took it after ${entry.rounds} round(s) of the escalation policy`
    case 'action':
      return `A person ran the action "${entry.action}": ${entry.ok ? 'it answered' : 'it failed'}${entry.status ? ` with HTTP ${entry.status}` : ''}`
  }
}

/**
 * Everything Octadash recorded around one emergency, for the model. Each area
 * that does not answer is named in `missing` rather than failing the whole.
 * People's names stay out; what they wrote stays in.
 */
export async function gatherEvidence(
  orgId: string,
  emergency: Emergency,
): Promise<ExplainEvidence> {
  const { db, clickhouse } = services()
  const { incident, data } = emergency
  const started = incident.started_at
  const end = incident.resolved_at ?? new Date()
  const from = new Date(started.getTime() - EVIDENCE_BEFORE_MS)
  const to = new Date(Math.min(end.getTime(), started.getTime() + EVIDENCE_AFTER_MS))
  const projectIds = [incident.project_id]
  const missing: string[] = []
  const safe = <T>(area: string, run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      missing.push(area)
      return fallback
    })

  const [deploys, rates, logs, endpoints, outages, shifts, runbook] = await Promise.all([
    safe(
      'deploys',
      () =>
        listProductDeploys(
          db,
          orgId,
          projectIds,
          new Date(started.getTime() - DEPLOYS_BEFORE_MS),
          10,
        ),
      [],
    ),
    safe(
      'errors',
      () =>
        errorRates(
          clickhouse,
          [{ orgId, projectId: incident.project_id }],
          to,
          Math.round((to.getTime() - from.getTime()) / 60_000),
        ),
      [],
    ),
    safe(
      'logs',
      () =>
        logProblems(
          clickhouse,
          { orgId, projectIds, from, to, hideHealthChecks: true },
          compileLogQuery([]),
          10,
        ),
      [],
    ),
    safe(
      'requests',
      () =>
        traceEndpoints(clickhouse, { orgId, projectIds, from, to, hideHealthChecks: true }, 100),
      [],
    ),
    safe('providers', () => providerOutages(db, orgId, projectIds, from, to), []),
    safe(
      'metrics',
      () =>
        metricShifts(clickhouse, {
          orgId,
          projectId: incident.project_id,
          from,
          at: started,
          to,
        }),
      [],
    ),
    safe(
      'runbook',
      () =>
        currentRunbook(db, {
          org_id: orgId,
          project_id: incident.project_id,
          monitor_id: incident.monitor_id,
          kind: incident.kind,
        }),
      null,
    ),
  ])
  const rate = rates[0]
  const heads = rate
    ? await issueHeads(
        db,
        rate.top.slice(0, 5).map((t) => t.issueId),
      ).catch(() => [])
    : []
  const uptime = summarizeChecks(emergency.checks)
  if (uptime && emergency.checked) {
    const { host, ip, tls, status, error, controls, sameServer } = emergency.checked
    uptime.diagnosis = { host, ip, tls, status, error, controls, sameServer }
  }
  const name = typeof data.name === 'string' ? data.name : (incident.monitor_name ?? '')
  return {
    emergency: {
      kind: incident.kind,
      title: cutText(name, 200),
      product: incident.project_name,
      startedAt: started.toISOString(),
      resolvedAt: incident.resolved_at?.toISOString() ?? null,
      data: trimData(data) as Record<string, unknown>,
    },
    uptime,
    timeline: emergency.timeline.map((entry) => ({
      at: entry.at.toISOString(),
      what: timelineText(entry),
    })),
    deploys: deploys
      .filter((d) => d.startedAt.getTime() <= to.getTime())
      .map((d) => ({
        at: d.startedAt.toISOString(),
        status: d.status,
        commit: d.commit.slice(0, 12),
        message: cutText(d.message, 200),
        rollback: d.rollback,
      })),
    errors: rate
      ? {
          count: rate.count,
          normal: Math.round(rate.normal),
          top: rate.top.slice(0, 5).map((t) => {
            const head = heads.find((h) => h.id === t.issueId)
            return {
              issue: head
                ? cutText(`${head.type}: ${head.value} (${head.culprit})`, 300)
                : t.issueId,
              count: t.count,
            }
          }),
        }
      : null,
    logs: logs.map((l) => ({
      level: l.level,
      service: l.service,
      message: cutText(l.message, 300),
      count: l.count,
    })),
    requests: pickRequests(endpoints),
    sameTime: emergency.sameTime.map((s) => ({
      product: s.product,
      title: cutText(s.name, 200),
      startedAt: s.startedAt.toISOString(),
    })),
    providers: outages
      .filter((o) => o.monitorId !== incident.monitor_id)
      .map((o) => ({
        name: o.name,
        startedAt: o.startedAt.toISOString(),
        endedAt: o.endedAt?.toISOString() ?? null,
      })),
    ...(shifts.length > 0
      ? {
          metrics: shifts,
          metricWindow: {
            from: from.toISOString(),
            minutesPerPoint: Math.round(shiftBuckets({ from, at: started, to }).step / 6) / 10,
            emergencyAt: shiftBuckets({ from, at: started, to }).atBucket,
          },
        }
      : {}),
    previous: emergency.previous
      ? {
          startedAt: emergency.previous.startedAt.toISOString(),
          minutes: emergency.previous.minutes,
        }
      : null,
    ...(runbook ? { runbook: { text: runbook.text, from: runbook.from } } : {}),
    missing,
  }
}

export type StartResult =
  { ok: true; id: string } | { ok: false; reason: 'off' | 'notFound' | 'running' }

/**
 * Starts explaining an emergency with the organization's own AI key. The
 * call runs in `run` (the caller decides whether to wait for it).
 */
export async function beginExplanation(
  orgId: string,
  incidentId: string,
  userId: string | null,
  access: string[] | null,
  /** The language the answer is written in. */
  locale: string,
): Promise<{ result: StartResult; run?: () => Promise<void> }> {
  const setting = await aiReady(orgId)
  if (!setting) return { result: { ok: false, reason: 'off' } }
  const emergency = await loadEmergency(orgId, incidentId, new Date(), access)
  if (!emergency) return { result: { ok: false, reason: 'notFound' } }
  const id = await startExplanation(services().db, {
    orgId,
    incidentId,
    provider: setting.provider,
    model: setting.model,
    by: userId,
  })
  if (!id) return { result: { ok: false, reason: 'running' } }
  return {
    result: { ok: true, id },
    run: () => runExplanation(orgId, id, setting, emergency, locale),
  }
}

/** Octadash's own AI spend shows in Costs, with the calls apps report. Never throws. */
export async function recordOwnCall(
  orgId: string,
  projectId: string,
  setting: AiSetting,
  result: AskResult,
  operation: string,
): Promise<void> {
  await insertAiCalls(services().clickhouse, [
    {
      org_id: orgId,
      project_id: projectId,
      source_id: OWN_SOURCE,
      timestamp: toClickHouseTime(new Date()),
      origin: 'octadash',
      provider: setting.provider,
      model: setting.model,
      operation,
      input_tokens: result.tokens.input,
      output_tokens: result.tokens.output,
      cache_read_tokens: result.tokens.cacheRead,
      cache_write_tokens: result.tokens.cacheWrite,
      cost_micros: result.costMicros,
      priced: setting.provider === 'openrouter' ? 'sent' : result.costMicros > 0 ? 'list' : 'none',
      duration_ms: 0,
      is_error: 0,
      trace_id: '',
      span_id: '',
      generation_id: result.id,
    },
  ]).catch(() => {})
}

/** Asks the model, keeps the answer and reports the call to Costs. Never throws. */
async function runExplanation(
  orgId: string,
  id: string,
  setting: AiSetting,
  emergency: Emergency,
  locale: string,
): Promise<void> {
  const { db, env } = services()
  try {
    const evidence = await gatherEvidence(orgId, emergency)
    const result = await askAi({
      provider: setting.provider,
      model: setting.model,
      key: decryptSecret(setting.apiKey, env.OCTADASH_SECRET),
      system: explainSystem(locale),
      prompt: explainPrompt(evidence),
      schema: EXPLANATION_SCHEMA as unknown as Record<string, unknown>,
      schemaName: 'explanation',
    })
    const spent = {
      inputTokens: result.tokens.input,
      outputTokens: result.tokens.output,
      costMicros: result.costMicros,
    }
    await recordOwnCall(orgId, emergency.incident.project_id, setting, result, 'explain_emergency')
    let answer: Explanation
    try {
      answer = parseExplanation(result.text)
    } catch (err) {
      await failExplanation(db, id, err instanceof AiError ? err.reason : 'answer', spent)
      return
    }
    await finishExplanation(db, id, { answer, ...spent })
  } catch (err) {
    await failExplanation(db, id, err instanceof AiError ? err.reason : 'provider').catch(() => {})
  } finally {
    await tellLive(orgId, 'incidents')
  }
}

export interface ExplanationView extends Omit<ExplanationRow, 'answer'> {
  answer: Explanation | null
}

export async function loadExplanations(
  orgId: string,
  incidentId: string,
): Promise<ExplanationView[]> {
  const rows = await listExplanations(services().db, orgId, incidentId)
  return rows.map((r) => ({ ...r, answer: (r.answer as Explanation | null) ?? null }))
}

const MODEL = /^[\w.:/@-]{1,120}$/

export type AiSettingsProblem = 'provider' | 'model' | 'key' | 'needKey' | 'newProviderKey'

/**
 * Saves the provider, model and switch. A new key is encrypted here; without
 * one the saved key stays, but only for the same provider (a key belongs to
 * one provider).
 */
export async function updateAiSettings(
  orgId: string,
  userId: string,
  input: { provider: string; model: string; key: string; enabled: boolean },
): Promise<
  { ok: true; provider: AiProvider; model: string } | { ok: false; problem: AiSettingsProblem }
> {
  const provider = input.provider as AiProvider
  if (!AI_PROVIDERS.includes(provider)) return { ok: false, problem: 'provider' }
  const model = input.model.trim() || DEFAULT_MODELS[provider]
  if (!MODEL.test(model)) return { ok: false, problem: 'model' }
  const key = input.key.trim()
  if (key && (key.length < 10 || key.length > 400 || /\s/.test(key)))
    return { ok: false, problem: 'key' }
  const { db, env } = services()
  if (!key) {
    const existing = await getAiSetting(db, orgId)
    if (!existing) return { ok: false, problem: 'needKey' }
    if (existing.provider !== provider) return { ok: false, problem: 'newProviderKey' }
  }
  const saved = await saveAiSetting(
    db,
    orgId,
    {
      provider,
      model,
      apiKey: key ? encryptSecret(key, env.OCTADASH_SECRET) : null,
      enabled: input.enabled,
    },
    userId,
  )
  return saved ? { ok: true, provider, model } : { ok: false, problem: 'needKey' }
}

/** One short question with the saved key: does the key work with this model? */
export async function testAiKey(
  orgId: string,
): Promise<
  | { ok: true; model: string; provider: AiProvider }
  | { ok: false; reason: AiError['reason'] | 'none'; model?: string; provider?: AiProvider }
> {
  const { db, env } = services()
  const setting = await getAiSetting(db, orgId)
  if (!setting) return { ok: false, reason: 'none' }
  try {
    await askAi({
      provider: setting.provider,
      model: setting.model,
      key: decryptSecret(setting.apiKey, env.OCTADASH_SECRET),
      system: 'Answer with the JSON asked for.',
      prompt: 'Reply with {"ok": true}.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok'],
        properties: { ok: { type: 'boolean' } },
      },
      schemaName: 'test',
      timeoutMs: 60_000,
    })
    return { ok: true, model: setting.model, provider: setting.provider }
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof AiError ? err.reason : 'provider',
      model: setting.model,
      provider: setting.provider,
    }
  }
}
