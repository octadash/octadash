import { decryptSecret } from '@octadash/core'
import {
  type AiSetting,
  type ExplanationRow,
  failExplanation,
  fillPostmortemBlanks,
  finishExplanation,
  getPostmortem,
  listExplanations,
  listMembers,
  type Postmortem,
  startExplanation,
} from '@octadash/db'
import {
  AiError,
  askAi,
  type Explanation,
  POSTMORTEM_SCHEMA,
  type PostmortemDraftAnswer,
  parsePostmortemDraft,
  postmortemPrompt,
  postmortemSystem,
} from '@octadash/integrations'
import { aiReady, gatherEvidence, recordOwnCall, type StartResult } from './ai-explain'
import { services } from './context'
import { type Emergency, loadEmergency } from './emergency'
import { tellLive } from './live'

export interface PostmortemDraftView extends Omit<ExplanationRow, 'answer'> {
  answer: (PostmortemDraftAnswer & { filled?: string[] }) | null
}

export interface PostmortemView {
  emergency: Emergency
  postmortem: Postmortem | null
  /** The last draft the AI wrote, running or done. */
  draft: PostmortemDraftView | null
  /** Names of the people it mentions (who wrote, who reviewed). */
  people: Map<string, string>
}

/** An incident's post-mortem with its timeline; null when the person cannot see the incident. */
export async function loadPostmortem(
  orgId: string,
  incidentId: string,
  access: string[] | null,
  now = new Date(),
): Promise<PostmortemView | null> {
  const { db } = services()
  const emergency = await loadEmergency(orgId, incidentId, now, access)
  if (!emergency) return null
  const [postmortem, drafts, members] = await Promise.all([
    getPostmortem(db, orgId, incidentId),
    listExplanations(db, orgId, incidentId, now, 1, 'postmortem'),
    listMembers(db, orgId),
  ])
  const last = drafts[0]
  return {
    emergency,
    postmortem,
    draft: last
      ? { ...last, answer: (last.answer as PostmortemDraftView['answer']) ?? null }
      : null,
    people: new Map(members.map((m) => [m.userId, m.name])),
  }
}

/**
 * Starts an AI draft of an incident's post-mortem. It fills only the parts
 * nobody wrote; `run` does the call (the caller decides whether to wait).
 */
export async function beginPostmortemDraft(
  orgId: string,
  incidentId: string,
  userId: string | null,
  access: string[] | null,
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
    purpose: 'postmortem',
  })
  if (!id) return { result: { ok: false, reason: 'running' } }
  return {
    result: { ok: true, id },
    run: () => runDraft(orgId, id, setting, emergency, locale),
  }
}

const minutesBetween = (from: Date, to: Date | null) =>
  to ? Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000)) : null

async function runDraft(
  orgId: string,
  id: string,
  setting: AiSetting,
  emergency: Emergency,
  locale: string,
): Promise<void> {
  const { db, env } = services()
  const { incident } = emergency
  try {
    const [evidence, explained] = await Promise.all([
      gatherEvidence(orgId, emergency),
      listExplanations(db, orgId, incident.id, new Date(), 5),
    ])
    const last = explained.find((e) => e.status === 'done')
    const hypotheses = ((last?.answer as Explanation | null)?.hypotheses ?? []).map((h) => ({
      title: h.title,
      likelihood: h.likelihood,
      evidence: h.evidence,
    }))
    const result = await askAi({
      provider: setting.provider,
      model: setting.model,
      key: decryptSecret(setting.apiKey, env.OCTADASH_SECRET),
      system: postmortemSystem(locale),
      prompt: postmortemPrompt({
        ...evidence,
        hypotheses,
        response: {
          tookMinutes: minutesBetween(incident.started_at, incident.acknowledged_at),
          lastedMinutes: minutesBetween(incident.started_at, incident.resolved_at),
        },
      }),
      schema: POSTMORTEM_SCHEMA as unknown as Record<string, unknown>,
      schemaName: 'postmortem',
    })
    const spent = {
      inputTokens: result.tokens.input,
      outputTokens: result.tokens.output,
      costMicros: result.costMicros,
    }
    await recordOwnCall(orgId, incident.project_id, setting, result, 'draft_postmortem')
    let draft: PostmortemDraftAnswer
    try {
      draft = parsePostmortemDraft(result.text)
    } catch (err) {
      await failExplanation(db, id, err instanceof AiError ? err.reason : 'answer', spent)
      return
    }
    const filled = await fillPostmortemBlanks(db, orgId, incident.id, draft)
    await finishExplanation(db, id, { answer: { ...draft, filled }, ...spent })
  } catch (err) {
    await failExplanation(db, id, err instanceof AiError ? err.reason : 'provider').catch(() => {})
  } finally {
    await tellLive(orgId, 'incidents')
  }
}
