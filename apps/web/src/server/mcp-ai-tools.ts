import { deleteAiSetting, getAiSetting, getIncident } from '@octadash/db'
import { DEFAULT_MODELS } from '@octadash/integrations'
import { z } from 'zod'
import { usdMicros } from '@/lib/ai-money'
import {
  beginExplanation,
  loadAiSettings,
  loadExplanations,
  testAiKey,
  updateAiSettings,
} from './ai-explain'
import { services } from './context'
import { tellLive } from './live'
import { panelUrl, type Tool } from './mcp-shared'
import { canManage } from './session'

/**
 * Explaining emergencies with the organization's own AI, the same as Settings
 * › AI and the Explain button. The key is pasted only in the panel.
 */

const page = () => `${panelUrl(services().env.OCTADASH_URL)}/settings/ai`

async function managerOf(orgId: string, userId: string) {
  const row = await services()
    .db.selectFrom('auth_member')
    .select('role')
    .where('organizationId', '=', orgId)
    .where('userId', '=', userId)
    .executeTakeFirst()
  if (!row || !canManage(row.role))
    throw new Error('The AI settings are for owners and admins of the organization.')
}

const PROBLEMS = {
  provider: 'Choose openai, anthropic or openrouter.',
  model: "Write the model's name as the provider does, without spaces.",
  key: 'That is not a key.',
  needKey: `No AI key is saved yet. A person pastes it in the panel: ${'{page}'}`,
  newProviderKey: `A key belongs to one provider; a new provider needs its key pasted in the panel: ${'{page}'}`,
} as const

const FAILURES = {
  key: 'The provider did not accept the key.',
  model: 'The provider does not know this model.',
  limit: 'The provider refused for now: no credit left or too many requests.',
  refused: 'The model declined to answer.',
  timeout: 'The provider took too long.',
  provider: 'The provider could not be reached or answered with an error.',
  answer: 'The model answered in a form Octadash could not read.',
  lost: 'The server restarted while it ran.',
} as const

export const failure = (reason: string | null) =>
  FAILURES[(reason ?? 'provider') as keyof typeof FAILURES] ?? FAILURES.provider

export const AI_TOOLS: Tool[] = [
  {
    name: 'ai_settings',
    needs: [['settings', 'read']],
    title: 'AI for explaining emergencies',
    description:
      "The organization's own AI provider used to explain emergencies: whether a key is saved (never the key), the provider, the model, whether Explain is on, and how many explanations ran this month and what they cost in US dollars. The key is pasted only in the panel (panel_page ai_key).",
    input: z.object({}),
    async run(_, { orgId }) {
      const ai = await loadAiSettings(orgId)
      return {
        key_saved: ai.configured,
        provider: ai.configured ? ai.provider : null,
        model: ai.configured ? ai.model : null,
        on: ai.enabled,
        this_month: { explanations: ai.month.count, cost: usdMicros(ai.month.costMicros, 'en') },
        suggested_models: DEFAULT_MODELS,
        page: page(),
      }
    },
  },
  {
    name: 'set_ai_settings',
    needs: [['settings', 'write']],
    title: 'Turn Explain on or off, or change the model',
    description:
      'Owners and admins: turns Explain with AI on or off, or changes the model of the saved provider. Needs a key already pasted in the panel; another provider needs its own key, pasted there too (panel_page ai_key). Turned on, anyone who can act on emergencies can ask for explanations, and the provider bills each one.',
    input: z.object({
      on: z.boolean().optional().describe('Turn Explain on (true) or off (false).'),
      model: z
        .string()
        .trim()
        .max(120)
        .optional()
        .describe('The model as the provider names it; empty for the suggested one.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      await managerOf(orgId, userId)
      const current = await getAiSetting(services().db, orgId)
      if (!current) throw new Error(PROBLEMS.needKey.replace('{page}', page()))
      const saved = await updateAiSettings(orgId, userId, {
        provider: current.provider,
        model: input.model === undefined ? current.model : String(input.model),
        key: '',
        enabled: input.on === undefined ? current.enabled : input.on === true,
      })
      if (!saved.ok) throw new Error(PROBLEMS[saved.problem].replace('{page}', page()))
      const after = await loadAiSettings(orgId)
      return { provider: after.provider, model: after.model, on: after.enabled }
    },
  },
  {
    name: 'test_ai_settings',
    needs: [['settings', 'write']],
    title: 'Test the AI key',
    description:
      'Owners and admins: asks the saved provider one short question with the saved key and model, and says whether it answered. Costs a few tokens.',
    input: z.object({}),
    writes: true,
    async run(_, { orgId, userId }) {
      await managerOf(orgId, userId)
      const result = await testAiKey(orgId)
      if (result.ok) return { ok: true, model: result.model }
      if (result.reason === 'none') throw new Error(PROBLEMS.needKey.replace('{page}', page()))
      return { ok: false, model: result.model, why: failure(result.reason) }
    },
  },
  {
    name: 'delete_ai_settings',
    needs: [
      ['settings', 'write'],
      ['settings', 'delete'],
    ],
    title: 'Remove the AI key',
    description:
      'Owners and admins: deletes the saved AI key; Explain disappears from emergencies. Explanations already written stay. Confirm with the person first.',
    input: z.object({}),
    deletes: true,
    async run(_, { orgId, userId }) {
      await managerOf(orgId, userId)
      await deleteAiSetting(services().db, orgId)
      return { removed: true }
    },
  },
  {
    name: 'explain_emergency',
    needs: [['alerts', 'write']],
    title: 'Explain an emergency with AI',
    description:
      "Asks the organization's own AI what may have caused one emergency (id from open_emergencies or incidents). It reads what Octadash recorded around it: the monitor's checks and diagnosis, deploys, errors, repeated log lines, requests, the product's metrics that moved the most, other emergencies and people's notes (never their names), and answers up to three hypotheses, each with its evidence, what to check and, when the evidence points to one, what may fix it. It may be wrong and it never acts. Waits for the answer (up to two minutes). Needs Explain turned on in Settings › AI; the provider bills each one.",
    input: z.object({
      id: z.string().uuid().describe('The emergency id.'),
      language: z.enum(['en', 'pt-BR']).default('en').describe('The language of the answer.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const id = String(input.id)
      if (!(await getIncident(services().db, orgId, id))) throw new Error('No such emergency.')
      const { result, run } = await beginExplanation(
        orgId,
        id,
        userId,
        null,
        input.language === 'pt-BR' ? 'pt-BR' : 'en',
      )
      if (!result.ok) {
        if (result.reason === 'off')
          throw new Error(`Explain with AI is off. An owner or admin turns it on: ${page()}`)
        if (result.reason === 'running')
          throw new Error(
            'An explanation of this emergency is already running; read it with emergency_explanations.',
          )
        throw new Error('No such emergency.')
      }
      await tellLive(orgId, 'incidents')
      await run?.()
      const [done] = await loadExplanations(orgId, id)
      if (!done || done.id !== result.id) return { id: result.id, status: 'running' }
      return explanationOut(done)
    },
  },
  {
    name: 'emergency_explanations',
    needs: [['alerts', 'read']],
    title: 'Explanations of an emergency',
    description:
      'The latest AI explanations of one emergency, newest first: the hypotheses with their evidence and what to check, the model and what each cost. Each may be wrong; none acted on anything.',
    input: z.object({ id: z.string().uuid().describe('The emergency id.') }),
    async run(input, { orgId }) {
      const id = String(input.id)
      if (!(await getIncident(services().db, orgId, id))) throw new Error('No such emergency.')
      return { explanations: (await loadExplanations(orgId, id)).map(explanationOut) }
    },
  },
]

function explanationOut(e: Awaited<ReturnType<typeof loadExplanations>>[number]) {
  return {
    id: e.id,
    status: e.status,
    at: e.createdAt.toISOString(),
    model: e.model,
    cost: usdMicros(e.costMicros, 'en'),
    ...(e.status === 'failed' ? { why: failure(e.error) } : {}),
    ...(e.answer
      ? {
          summary: e.answer.summary,
          hypotheses: e.answer.hypotheses,
          missing: e.answer.missing,
        }
      : {}),
  }
}
