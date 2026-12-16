import {
  checkGoal,
  deleteGoal,
  GOAL_KINDS,
  getGoal,
  goalConversions,
  listGoals,
  listMembers,
  saveGoal,
  trafficSummary,
} from '@octadash/db'
import { z } from 'zod'
import { services } from './context'
import { done, oneProduct, oneProductInput, product, productsOf, type Tool } from './mcp-shared'

/**
 * Goals of a site, as "New goal" makes them on the Traffic page: a page (with
 * `*` for any part) or an event that visitors should reach. They live with
 * Traffic: reading needs read on traffic, saving write.
 */

const ERRORS = {
  name: 'Give the goal a name of up to 80 characters.',
  kind: 'kind is page or event.',
  match: 'Say which page or event, up to 300 characters.',
  full: 'A product keeps up to 20 goals. Delete one first.',
  taken: 'This product already has a goal for this page or event.',
} as const

async function personName(orgId: string, userId: string) {
  const members = await listMembers(services().db, orgId)
  const me = members.find((m) => m.userId === userId)
  return me?.name?.trim() || 'AI app'
}

export const GOAL_TOOLS: Tool[] = [
  {
    name: 'goals',
    needs: [['traffic', 'read']],
    title: 'Site goals and how many reached them',
    description:
      "The goals of the products (a page, where * is any part, or an event visitors should reach), each with the visitors who reached it over the last days, how many times, and the rate over the product's visitors. Give a goal's id to the traffic tool as goal to see where the visitors who reached it came from.",
    input: z.object({
      product,
      days: z
        .number()
        .int()
        .min(1)
        .max(90)
        .default(7)
        .describe('How many days back, 7 by default.'),
    }),
    async run(input, { orgId }) {
      const { clickhouse, db } = services()
      const { all, scope: chosen } = await productsOf(orgId, input.product as string | undefined)
      const ids = chosen.map((p) => p.id)
      const goals = await listGoals(db, orgId, ids)
      const to = new Date()
      const from = new Date(to.getTime() - Number(input.days) * 86_400_000)
      const scope = { orgId, projectIds: ids, from, to }
      const [counts, visitors] = await Promise.all([
        goalConversions(clickhouse, scope, goals),
        Promise.all(
          [...new Set(goals.map((g) => g.projectId))].map(
            async (id) =>
              [
                id,
                (await trafficSummary(clickhouse, { ...scope, projectIds: [id] })).visitors,
              ] as const,
          ),
        ).then((list) => new Map(list)),
      ])
      return {
        period: { from, to, days: Number(input.days) },
        goals: goals.map((g) => {
          const count = counts.get(g.id) ?? { visitors: 0, completions: 0 }
          const total = visitors.get(g.projectId) ?? 0
          return {
            id: g.id,
            product: all.find((p) => p.id === g.projectId)?.slug ?? g.projectId,
            name: g.name,
            kind: g.kind,
            match: g.match,
            visitors: count.visitors,
            completions: count.completions,
            rate: total > 0 ? Math.round((count.visitors / total) * 1000) / 1000 : null,
          }
        }),
      }
    },
  },
  {
    name: 'save_goal',
    writes: true,
    needs: [['traffic', 'write']],
    title: 'Save a site goal',
    description:
      'Adds a goal to a product, or changes one (id), as "New goal" does on the Traffic page: kind page with a path in match (* for any part, like /checkout/*/done) or kind event with the event name (like signed_up). At most 20 per product, one per page or event.',
    input: z.object({
      product: oneProductInput,
      id: z.string().optional().describe('A goal to change; leave out to add one.'),
      name: z.string().min(1).max(80),
      kind: z.enum(GOAL_KINDS),
      match: z.string().min(1).max(300),
    }),
    async run(input, { orgId, userId }) {
      const project = await oneProduct(orgId, String(input.product))
      const goal = {
        name: String(input.name),
        kind: input.kind as (typeof GOAL_KINDS)[number],
        match: String(input.match),
      }
      const wrong = checkGoal(goal)
      if (wrong) throw new Error(ERRORS[wrong])
      const saved = await saveGoal(
        services().db,
        orgId,
        project.id,
        goal,
        await personName(orgId, userId),
        (input.id as string | undefined) ?? undefined,
      )
      if (saved === null) throw new Error('No such goal in this product: see goals for the ids.')
      if (typeof saved === 'string') throw new Error(ERRORS[saved])
      return done(input.id ? 'changed' : 'saved', {
        id: saved.id,
        product: project.slug,
        page: `/p/${project.slug}/traffic`,
      })
    },
  },
  {
    name: 'delete_goal',
    writes: true,
    deletes: true,
    needs: [
      ['traffic', 'write'],
      ['traffic', 'delete'],
    ],
    title: 'Delete a site goal',
    description: 'Deletes a goal. Only the goal: the page views and events stay.',
    input: z.object({ goal: z.string().describe('The goal id, from goals.') }),
    async run(input, { orgId }) {
      const { db } = services()
      const goal = await getGoal(db, orgId, String(input.goal))
      if (!goal) throw new Error('No such goal: see goals for the ids.')
      await deleteGoal(db, orgId, goal.id)
      return done('deleted', { id: goal.id, name: goal.name })
    },
  },
]
