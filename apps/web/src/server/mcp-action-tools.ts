import { deleteAction, getIncident, listActionRuns, listActions, saveAction } from '@octadash/db'
import { z } from 'zod'
import { services } from './context'
import { tellLive } from './live'
import { oneProduct, oneProductInput, productsOf, type Tool } from './mcp-shared'
import { runEmergencyAction } from './run-action'

/**
 * Safe actions on an emergency, the same as Product settings › Actions on an
 * emergency and the Run button: requests the owner set up, run only when a
 * person asks. The secret header is set in the panel or here, never read back.
 */

const actionView = (a: Awaited<ReturnType<typeof listActions>>[number], slug: string) => ({
  id: a.id,
  product: slug,
  name: a.name,
  note: a.note,
  method: a.method,
  url: a.url,
  header: a.header_name,
  secretSaved: a.has_secret,
  body: a.body,
})

export const ACTION_TOOLS: Tool[] = [
  {
    name: 'list_actions',
    needs: [['alerts', 'read']],
    title: 'Actions on an emergency',
    description:
      'The safe actions set up for a product (a request such as restarting it on its platform) that a person can run from one of its emergencies, without their secret header. Give id (an emergency) to also get the runs on that emergency, newest first.',
    input: z.object({
      product: z.string().optional().describe('Product slug or name; leave out for every product.'),
      id: z.string().uuid().optional().describe('An emergency id, for its runs.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { scope } = await productsOf(orgId, input.product as string | undefined)
      const slugOf = new Map(scope.map((p) => [p.id, p.slug]))
      const actions = await listActions(
        db,
        orgId,
        scope.map((p) => p.id),
      )
      const id = input.id as string | undefined
      if (id && !(await getIncident(db, orgId, id))) throw new Error('No such emergency.')
      return {
        actions: actions.map((a) => actionView(a, slugOf.get(a.project_id) ?? '')),
        ...(id
          ? {
              runs: (await listActionRuns(db, orgId, id)).map((r) => ({
                action: r.action_name,
                at: r.started_at,
                via: r.via,
                ok: r.ok,
                status: r.status,
                answer: r.detail,
              })),
            }
          : {}),
      }
    },
  },
  {
    name: 'save_action',
    needs: [['alerts', 'write']],
    title: 'Set up an action on an emergency',
    description:
      'Adds or changes (with id) a safe action of a product: one request a person runs from an emergency, such as POST https://coolify.example.com/api/v1/applications/<uuid>/restart with header Authorization. Octadash never runs it by itself. header_value is kept encrypted and never shown again; leave it out on a change to keep it, "" removes it. Ask the person for the secret in the panel rather than in the chat when you can.',
    input: z.object({
      product: oneProductInput,
      id: z.string().uuid().optional().describe('An action id from list_actions, to change it.'),
      name: z.string().trim().min(1).max(80).describe('What the button says: "Restart the API".'),
      note: z.string().max(500).default('').describe('When to use it, shown beside the button.'),
      method: z.enum(['POST', 'PUT', 'GET']).default('POST'),
      url: z.string().url().max(2000),
      header_name: z
        .string()
        .max(80)
        .regex(/^[A-Za-z0-9-]*$/)
        .optional()
        .describe('A header carrying a secret, such as Authorization.'),
      header_value: z.string().max(4000).optional(),
      body: z.string().max(4000).optional().describe('JSON sent as application/json.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db, env } = services()
      const project = await oneProduct(orgId, String(input.product))
      const url = new URL(String(input.url))
      if (url.protocol !== 'https:' && url.protocol !== 'http:')
        throw new Error('Use an address that starts with https:// or http://.')
      const body = (input.body as string | undefined)?.trim() || null
      if (body) JSON.parse(body)
      const value = input.header_value as string | undefined
      const id = await saveAction(
        db,
        orgId,
        project.id,
        {
          id: input.id as string | undefined,
          name: String(input.name),
          note: String(input.note ?? ''),
          method: input.method as 'POST' | 'PUT' | 'GET',
          url: url.toString(),
          headerName: (input.header_name as string | undefined) || null,
          headerValue: value === undefined ? (input.id ? undefined : null) : value || null,
          body,
        },
        { secret: env.OCTADASH_SECRET, userId },
      )
      if (!id) throw new Error('No such action in this product.')
      const [saved] = (await listActions(db, orgId, [project.id])).filter((a) => a.id === id)
      if (!saved) throw new Error('No such action in this product.')
      return { action: actionView(saved, project.slug) }
    },
  },
  {
    name: 'delete_action',
    needs: [['alerts', 'delete']],
    title: 'Delete an action on an emergency',
    description:
      'Deletes a safe action of a product (id from list_actions). Its past runs stay in the emergencies they ran on.',
    input: z.object({ id: z.string().uuid() }),
    deletes: true,
    async run(input, { orgId }) {
      const deleted = await deleteAction(services().db, orgId, String(input.id))
      if (!deleted) throw new Error('No such action.')
      return { deleted: deleted.id, name: deleted.name }
    },
  },
  {
    name: 'run_action',
    needs: [['alerts', 'write']],
    title: 'Run an action on an emergency',
    description:
      "Runs one safe action (list_actions) on one emergency of its product, as the person who approved this app, and returns what the address answered. Only when the person asked for it in this conversation: it may restart a service. The same action runs at most once a minute per emergency; the run is written in the emergency's history and the audit log.",
    input: z.object({
      id: z.string().uuid().describe('The emergency id, from open_emergencies.'),
      action: z.string().uuid().describe('The action id, from list_actions.'),
    }),
    writes: true,
    async run(input, { orgId, userId, via }) {
      const { db } = services()
      const incident = await getIncident(db, orgId, String(input.id))
      if (!incident) throw new Error('No such emergency.')
      const result = await runEmergencyAction({
        orgId,
        actionId: String(input.action),
        incident: { id: incident.id, project_id: incident.project_id },
        userId,
        via: via ?? 'mcp',
      })
      if ('refused' in result)
        throw new Error(
          result.refused === 'recent'
            ? 'It ran on this emergency less than a minute ago.'
            : 'No such action for the product of this emergency.',
        )
      await tellLive(orgId, 'incidents')
      return { ok: result.ok, status: result.status, answer: result.detail }
    },
  },
]
