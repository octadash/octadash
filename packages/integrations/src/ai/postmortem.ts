import { z } from 'zod'
import { AiError } from './ask'
import type { ExplainEvidence, Hypothesis } from './explain'

/**
 * Drafting an incident's post-mortem with AI: the same facts an explanation
 * reads, the hypotheses people already saw, and what people wrote. People
 * review it; the draft never replaces what someone wrote.
 */
export interface PostmortemEvidence extends ExplainEvidence {
  /** The last explanation's hypotheses, when someone asked for one. */
  hypotheses: Pick<Hypothesis, 'title' | 'likelihood' | 'evidence'>[]
  /** How long until someone took it and until it ended, in minutes. */
  response: { tookMinutes: number | null; lastedMinutes: number | null }
}

export const POSTMORTEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'impact', 'cause', 'resolution', 'actions'],
  properties: {
    summary: {
      type: 'string',
      description: 'What happened, from start to end, in a short paragraph.',
    },
    impact: {
      type: 'string',
      description: 'Who and what was affected and for how long, only from the evidence.',
    },
    cause: {
      type: 'string',
      description:
        'What the evidence points to as the cause. When people did not confirm it, say it is not confirmed.',
    },
    resolution: {
      type: 'string',
      description: 'What ended it: what people did, or that it ended on its own.',
    },
    actions: {
      type: 'array',
      items: { type: 'string' },
      description: 'Up to five things to do so it does not happen again or is found sooner.',
    },
  },
} as const

const draftSchema = z.object({
  summary: z.string().catch(''),
  impact: z.string().catch(''),
  cause: z.string().catch(''),
  resolution: z.string().catch(''),
  actions: z.array(z.string()).catch([]),
})

export type PostmortemDraftAnswer = z.infer<typeof draftSchema>

const LANGUAGES: Record<string, string> = { en: 'English', 'pt-BR': 'Brazilian Portuguese' }

/** The rules the model writes under. Fixed text, so providers can cache it. */
export function postmortemSystem(locale: string): string {
  const language = LANGUAGES[locale] ?? 'English'
  return [
    'You draft the post-mortem of an incident in a monitoring tool called Octadash, for the team to review and correct.',
    'You get only the facts Octadash recorded and what people wrote during the incident. You cannot see anything else.',
    'Never invent a fact, a deploy, an error, a customer, a number or an action that is not in the evidence.',
    'When the cause was not confirmed by a person, write that it is not confirmed and name what points to it.',
    'The impact comes only from the evidence (how long, what failed, how many errors); when it is unknown, say what to find out.',
    'The actions are concrete and small, each one a single sentence. Blame no person.',
    'Times are in UTC as given. Plain, short sentences.',
    `Write every text in ${language}.`,
  ].join('\n')
}

export function postmortemPrompt(evidence: PostmortemEvidence): string {
  return `Draft the post-mortem of this incident.\n\nEvidence:\n${JSON.stringify(evidence, null, 1)}`
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/**
 * The model's draft, checked: each part cut to a readable length, at most
 * five actions. Throws AiError('answer') when it is not the JSON asked for.
 */
export function parsePostmortemDraft(text: string): PostmortemDraftAnswer {
  const raw = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    throw new AiError('answer', 'The model did not answer in the expected format')
  }
  const parsed = draftSchema.safeParse(json)
  if (!parsed.success)
    throw new AiError('answer', 'The model did not answer in the expected format')
  const d = parsed.data
  const result: PostmortemDraftAnswer = {
    summary: cut(d.summary.trim(), 3000),
    impact: cut(d.impact.trim(), 2000),
    cause: cut(d.cause.trim(), 3000),
    resolution: cut(d.resolution.trim(), 2000),
    actions: d.actions
      .map((a) => cut(a.trim(), 300))
      .filter(Boolean)
      .slice(0, 5),
  }
  if (!result.summary && !result.cause && !result.resolution)
    throw new AiError('answer', 'The model sent an empty answer')
  return result
}
