import { listConnectionApps } from '@octadash/db'
import { z } from 'zod'
import { services } from './context'
import { oneProduct, panelUrl, type Tool } from './mcp-shared'
import {
  loadSearchConsole,
  SEARCH_CONSOLE_ERRORS,
  searchConsoleConnections,
} from './search-console'
import { STORE_ERRORS, setAppsProduct } from './stores'
import { listProjects } from './visible'

/**
 * The tools for Google Search Console: clicks, impressions, CTR, position
 * and the top queries and pages of a product's sites, and the product each
 * site belongs to. Connecting takes the service account's JSON key, so it
 * stays in the panel (panel_page search_console_keys).
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`

const HOW_TO_CONNECT = (at: string) =>
  `the person connects one at ${at}: the JSON key of a service account added as a user of each site in Search Console; never in the chat.`

async function oneConnection(orgId: string, chosen: unknown) {
  const all = await searchConsoleConnections(orgId)
  if (all.length === 0)
    throw new Error(
      `No Search Console account is connected; ${HOW_TO_CONNECT(page('/settings/integrations'))}`,
    )
  const wanted = String(chosen ?? '')
    .trim()
    .toLowerCase()
  if (!wanted && all.length === 1) return all[0] as (typeof all)[number]
  const found = all.filter((c) => c.id === wanted || c.name.toLowerCase() === wanted)
  if (found.length !== 1)
    throw new Error(
      `Name the account. Accounts: ${all.map((c) => `${c.name} (${c.id})`).join(', ')}.`,
    )
  return found[0] as (typeof all)[number]
}

const round = (n: number | null, digits: number) =>
  n === null ? null : Math.round(n * 10 ** digits) / 10 ** digits

export const SEARCH_TOOLS: Tool[] = [
  {
    name: 'search_console',
    needs: [['traffic', 'read']],
    title: 'Google Search (Search Console)',
    description:
      "Google Search numbers of a product's sites, from Google Search Console, as SEO › Google Search shows: clicks, impressions, CTR (0 to 1) and average position (1 is the top, averaged by impressions) over the last days Google has made final (28 by default; Google closes a day two or three days late, so through says the last one), against the same number of days before, the clicks and impressions per day, and the top queries and pages with their own numbers. Also lists every Search Console account and its sites with their product (a site without a product is not read), so set_search_site_product can give one a product.",
    input: z.object({
      product: z.string().optional().describe('Product slug or name. Leave out for every product.'),
      days: z.number().int().min(7).max(90).optional().describe('Days to sum, 28 by default.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const products = await listProjects(db, orgId)
      const scope = input.product
        ? [await oneProduct(orgId, input.product as string)]
        : products.map((p) => ({ id: p.id, slug: p.slug }))
      const accounts = await searchConsoleConnections(orgId)
      const slug = new Map(products.map((p) => [p.id, p.slug]))
      const view = await loadSearchConsole(
        orgId,
        scope.map((p) => p.id),
        (input.days as number | undefined) ?? 28,
      )
      const s = view.summary
      const totals = (t: NonNullable<typeof s>['period']) => ({
        clicks: t.clicks,
        impressions: t.impressions,
        ctr: round(t.ctr, 4),
        position: round(t.position, 2),
      })
      return {
        accounts: await Promise.all(
          accounts.map(async (c) => ({
            id: c.id,
            name: c.name,
            serviceAccount: c.key_hint,
            state: c.status,
            error: c.last_error,
            readAt: c.synced_at,
            sites: (await listConnectionApps(db, c.id))
              .filter((a) => !a.goneAt)
              .map((a) => ({
                site: a.id,
                name: a.name,
                product: a.projectId ? (slug.get(a.projectId) ?? null) : null,
                through: a.dataThrough,
                error: a.requestError,
              })),
          })),
        ),
        ...(accounts.length === 0
          ? { connect: HOW_TO_CONNECT(page('/settings/integrations')) }
          : {}),
        sites: view.sites.map((x) => x.id),
        ...(s?.through
          ? {
              from: s.from,
              through: s.through,
              days: s.days,
              period: totals(s.period),
              before: totals(s.before),
              daily: s.daily,
              topQueries: s.queries.map((q) => ({ query: q.key, ...totals(q) })),
              topPages: s.pages.map((p) => ({ page: p.key, ...totals(p) })),
            }
          : { through: null }),
      }
    },
  },
  {
    name: 'set_search_site_product',
    needs: [['traffic', 'write']],
    title: 'Give a Search Console site its product',
    description:
      'Says which product a site of a Search Console account belongs to, as the product picker on the account page does. With a product, Octadash reads it at the next read (within three hours): 16 months of days, then the top queries, pages, countries and devices of each day, a month at a time. product null stops reading the site; what was read stays. Sites by their Search Console address (sc-domain:example.com or https://www.example.com/) or name, from search_console.',
    input: z.object({
      account: z
        .string()
        .optional()
        .describe('The Search Console account (id or name); optional when there is only one.'),
      sites: z.array(z.string().min(1)).min(1).max(200).describe('The sites, by address or name.'),
      product: z.string().nullable().describe('The product (name or slug), or null for none.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.account)
      const sites = await listConnectionApps(services().db, connection.id)
      const ids: string[] = []
      for (const wanted of input.sites as string[]) {
        const w = wanted.trim()
        const found =
          sites.find((s) => s.id === w) ??
          sites.filter((s) => !s.goneAt && s.name.toLowerCase() === w.toLowerCase())[0]
        if (!found)
          throw new Error(
            `No site "${wanted}" in ${connection.name}. Sites: ${sites.map((s) => s.id).join(', ') || 'none'}. A site appears once the service account is added as its user in Search Console.`,
          )
        ids.push(found.id)
      }
      const result = await setAppsProduct(
        orgId,
        connection.id,
        ids,
        (input.product as string | null) || null,
      )
      if (!result.ok)
        throw new Error(
          result.error === 'notFound' ? SEARCH_CONSOLE_ERRORS.notFound : STORE_ERRORS[result.error],
        )
      return {
        changed: result.changed,
        product: input.product ?? null,
        readsAt: 'the next read, within three hours',
      }
    },
  },
]
