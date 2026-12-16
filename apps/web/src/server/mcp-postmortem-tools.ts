import {
  getIncident,
  POSTMORTEM_ACTION_MAX,
  POSTMORTEM_ACTIONS_MAX,
  POSTMORTEM_STATUSES,
  POSTMORTEM_TEXT_MAX,
  type PostmortemStatus,
  savePostmortem,
} from '@octadash/db'
import { z } from 'zod'
import { usdMicros } from '@/lib/ai-money'
import { timelineText } from './ai-explain'
import { services } from './context'
import { tellLive } from './live'
import { failure } from './mcp-ai-tools'
import { panelUrl, type Tool } from './mcp-shared'
import { beginPostmortemDraft, loadPostmortem } from './postmortems'

/** Post-mortems, the same as the post-mortem page of an emergency. */

const text = (what: string) => z.string().max(POSTMORTEM_TEXT_MAX).optional().describe(what)

async function postmortemOut(orgId: string, id: string) {
  const view = await loadPostmortem(orgId, id, null)
  if (!view) throw new Error('No such incident.')
  const { emergency, postmortem, draft, people } = view
  const { incident } = emergency
  const name = (userId: string | null) => (userId ? (people.get(userId) ?? 'someone') : null)
  return {
    id: incident.id,
    product: incident.project_slug,
    incident: {
      kind: incident.kind,
      name: (emergency.data as { name?: unknown }).name ?? incident.monitor_name ?? null,
      startedAt: incident.started_at.toISOString(),
      endedAt: incident.resolved_at?.toISOString() ?? null,
      tookIt: incident.acknowledged_name,
    },
    status: postmortem?.status ?? null,
    summary: postmortem?.summary ?? '',
    impact: postmortem?.impact ?? '',
    cause: postmortem?.cause ?? '',
    resolution: postmortem?.resolution ?? '',
    actions: postmortem?.actions ?? [],
    updatedBy: name(postmortem?.updatedBy ?? null),
    updatedAt: postmortem?.updatedAt.toISOString() ?? null,
    reviewedBy: name(postmortem?.reviewedBy ?? null),
    reviewedAt: postmortem?.reviewedAt?.toISOString() ?? null,
    timeline: emergency.timeline.map((e) => ({ at: e.at.toISOString(), what: timelineText(e) })),
    lastAiDraft: draft
      ? {
          status: draft.status,
          at: draft.createdAt.toISOString(),
          model: draft.model,
          cost: usdMicros(draft.costMicros, 'en'),
          ...(draft.status === 'failed' ? { why: failure(draft.error) } : {}),
          ...(draft.answer?.filled ? { filled: draft.answer.filled } : {}),
        }
      : null,
    page: `${panelUrl(services().env.OCTADASH_URL)}/p/${incident.project_slug}/emergencies/${incident.id}/postmortem`,
  }
}

export const POSTMORTEM_TOOLS: Tool[] = [
  {
    name: 'postmortem',
    needs: [['alerts', 'read']],
    title: 'Post-mortem of an incident',
    description:
      "The post-mortem of one incident (id from incidents or open_emergencies): its state (draft, review or done, null when nobody started one), summary, impact, cause, what fixed it, the actions with whether each is done, who saved and reviewed it, and the incident's own timeline, which nobody edits.",
    input: z.object({ id: z.string().uuid().describe('The incident id.') }),
    async run(input, { orgId }) {
      return postmortemOut(orgId, String(input.id))
    },
  },
  {
    name: 'save_postmortem',
    needs: [['alerts', 'write']],
    title: 'Write a post-mortem',
    description:
      'Writes the post-mortem of one incident, creating it the first time. Only the parts given change; actions, when given, replace the list. status moves it: draft while people write, review when it is ready to read, done once someone reviewed it (keeps who and when). Write what the evidence and the people say; a cause nobody confirmed is written as not confirmed.',
    input: z.object({
      id: z.string().uuid().describe('The incident id.'),
      summary: text('What happened from start to end, in a few sentences.'),
      impact: text('Who and what was affected, and for how long.'),
      cause: text('Why it happened, or that it is not confirmed yet.'),
      resolution: text('What ended it.'),
      actions: z
        .array(
          z.object({
            text: z.string().min(1).max(POSTMORTEM_ACTION_MAX),
            done: z.boolean().default(false),
          }),
        )
        .max(POSTMORTEM_ACTIONS_MAX)
        .optional()
        .describe('What to do so it does not happen again; replaces the list.'),
      status: z.enum(POSTMORTEM_STATUSES as [PostmortemStatus, ...PostmortemStatus[]]).optional(),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const id = String(input.id)
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
      const saved = await savePostmortem(services().db, {
        orgId,
        incidentId: id,
        userId,
        summary: str(input.summary),
        impact: str(input.impact),
        cause: str(input.cause),
        resolution: str(input.resolution),
        actions: Array.isArray(input.actions)
          ? (input.actions as { text: string; done: boolean }[])
          : undefined,
        status: input.status as PostmortemStatus | undefined,
      })
      if (!saved.ok) throw new Error('No such incident.')
      await tellLive(orgId, 'incidents')
      return postmortemOut(orgId, id)
    },
  },
  {
    name: 'draft_postmortem',
    needs: [['alerts', 'write']],
    title: 'Draft a post-mortem with AI',
    description:
      "Asks the organization's own AI to write the parts of an incident's post-mortem that are still empty, from what Octadash recorded around it, the notes and the last explanation. It never replaces what someone wrote; people review the draft. Waits for it (up to two minutes). Needs AI turned on in Settings › AI; the provider bills each one.",
    input: z.object({
      id: z.string().uuid().describe('The incident id.'),
      language: z.enum(['en', 'pt-BR']).default('en').describe('The language of the draft.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const id = String(input.id)
      if (!(await getIncident(services().db, orgId, id))) throw new Error('No such incident.')
      const { result, run } = await beginPostmortemDraft(
        orgId,
        id,
        userId,
        null,
        input.language === 'pt-BR' ? 'pt-BR' : 'en',
      )
      if (!result.ok) {
        if (result.reason === 'off')
          throw new Error(
            `AI is off. An owner or admin turns it on: ${panelUrl(services().env.OCTADASH_URL)}/settings/ai`,
          )
        if (result.reason === 'running')
          throw new Error(
            'A draft of this post-mortem is already running; read it with postmortem.',
          )
        throw new Error('No such incident.')
      }
      await tellLive(orgId, 'incidents')
      await run?.()
      return postmortemOut(orgId, id)
    },
  },
]
