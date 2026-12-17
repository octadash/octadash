import { getTrafficImport, listMembers, listTrafficImports } from '@octadash/db'
import { z } from 'zod'
import { services } from './context'
import {
  done,
  oneProduct,
  oneProductInput,
  panelUrl,
  product,
  productsOf,
  type Tool,
} from './mcp-shared'
import { importPlausible, importUmami, MAX_IMPORT_BYTES, removeImport } from './traffic-import'

/**
 * Traffic history from another tool, as "Import history" on Set up Traffic
 * does it: Plausible's CSV export or Umami's raw events for one product.
 * Google Analytics needs a service account key, which never goes through the
 * chat: the person imports it in the panel. Reading needs read on traffic,
 * importing write, deleting delete.
 */

const page = (slug: string) => `${panelUrl(services().env.OCTADASH_URL)}/p/${slug}/traffic/setup`

const UMAMI_PROBLEMS: Record<string, string> = {
  columns: 'lacks a column of Umami events (created_at, session_id, url_path, event_type).',
  line: 'has a page view or event without a time or session.',
}

const PROBLEMS: Record<string, string> = {
  file: 'is not a file of a Plausible export: name each file as Plausible did (imported_visitors_..., imported_sources_...).',
  columns: 'lacks a column Plausible exports.',
  line: 'has a line without a date as 2024-01-31 or with a number that is not whole and positive.',
  visitors: 'imported_visitors is required: it carries the totals of each day.',
  too_many: 'More than two million lines: import a shorter period at a time.',
  empty: 'The export has no day to bring.',
}

async function personName(orgId: string, userId: string) {
  const members = await listMembers(services().db, orgId)
  return members.find((m) => m.userId === userId)?.name?.trim() || 'AI app'
}

export const IMPORT_TOOLS: Tool[] = [
  {
    name: 'traffic_imports',
    needs: [['traffic', 'read']],
    title: 'Traffic history imported from another tool',
    description:
      "The imports of the products' traffic history (Plausible's CSV export, Umami's events, Google Analytics 4): the tool, the days each covers and its page views. Traffic adds them for the days before a product's first page view, while no filter but product is on. Gives the panel page where a person uploads an export or imports from Google Analytics.",
    input: z.object({ product }),
    async run(input, { orgId }) {
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const imports = await listTrafficImports(
        services().db,
        orgId,
        scope.map((p) => p.id),
      )
      return {
        imports: imports.map((i) => {
          const slug = all.find((p) => p.id === i.projectId)?.slug ?? i.projectId
          return {
            id: i.id,
            product: slug,
            tool: i.tool,
            firstDay: i.firstDay,
            lastDay: i.lastDay,
            pageviews: i.pageviews,
            visitors: i.visitors,
            by: i.createdBy,
            at: i.createdAt,
          }
        }),
        upload: scope.length === 1 && scope[0] ? page(scope[0].slug) : undefined,
      }
    },
  },
  {
    name: 'import_traffic',
    writes: true,
    needs: [['traffic', 'write']],
    title: 'Import traffic history from Plausible or Umami',
    description:
      "Brings another tool's history into one product's Traffic, as \"Import history\" on Set up Traffic does. Plausible (the default): give each CSV file with the name Plausible gave it (imported_visitors_20240101_20241231.csv is required; sources, pages, entry and exit pages, locations, devices, browsers, operating systems and custom events are optional) and its text. Umami: CSV files of raw events with at least created_at (UTC), session_id, url_path and event_type (1 page view, 2 event), and optionally event_name, referrer_domain, hostname, utm_source, utm_medium, utm_campaign, browser, os, device, country, region, city, screen, language and page_title. Days from the product's first own page view on are left out, and days another import brought are refused. For a big export, or for Google Analytics (it needs a service account key, which never goes through the chat), give the person the upload page from traffic_imports.",
    input: z.object({
      product: oneProductInput,
      tool: z
        .enum(['plausible', 'umami'])
        .optional()
        .describe('Which tool exported the files. Plausible when left out.'),
      files: z
        .array(
          z.object({
            name: z
              .string()
              .min(1)
              .max(300)
              .describe('The file name (for Plausible, as Plausible named it).'),
            csv: z.string().describe('The whole CSV text, header line included.'),
          }),
        )
        .min(1)
        .max(20),
    }),
    async run(input, { orgId, userId }) {
      const project = await oneProduct(orgId, String(input.product))
      const files = (input.files as { name: string; csv: string }[]).map((f) => ({
        name: f.name,
        text: f.csv,
      }))
      const size = files.reduce((n, f) => n + Buffer.byteLength(f.text), 0)
      if (size > MAX_IMPORT_BYTES) {
        throw new Error(`Over 50 MB: the person uploads it at ${page(project.slug)}.`)
      }
      const umami = input.tool === 'umami'
      const request = {
        orgId,
        projectId: project.id,
        fileName: files.map((f) => f.name).join(', '),
        files,
        by: await personName(orgId, userId),
      }
      const outcome = umami ? await importUmami(request) : await importPlausible(request)
      if (!outcome.ok) {
        const p = outcome.problem
        if (p.kind === 'measured')
          throw new Error(`Octadash has counted this product since ${p.since}: no day before it.`)
        if (p.kind === 'overlap')
          throw new Error(
            `Another import already brought ${p.firstDay} to ${p.lastDay}: delete it first (delete_traffic_import) or send other days.`,
          )
        const file = 'file' in p ? `${p.file} ` : ''
        const line = 'line' in p ? ` (line ${p.line})` : ''
        const words = (umami ? UMAMI_PROBLEMS[p.kind] : undefined) ?? PROBLEMS[p.kind]
        throw new Error(`${file}${words ?? 'The import did not finish.'}${line}`)
      }
      return done('imported', {
        id: outcome.import.id,
        product: project.slug,
        tool: outcome.import.tool,
        firstDay: outcome.import.firstDay,
        lastDay: outcome.import.lastDay,
        pageviews: outcome.import.pageviews,
        visitors: outcome.import.visitors,
        daysLeftOut: outcome.skippedDays,
        page: `/p/${project.slug}/traffic`,
      })
    },
  },
  {
    name: 'delete_traffic_import',
    writes: true,
    deletes: true,
    needs: [
      ['traffic', 'write'],
      ['traffic', 'delete'],
    ],
    title: 'Delete imported traffic history',
    description:
      "Deletes one import and its numbers: Traffic stops counting those days at once. Octadash's own page views stay.",
    input: z.object({ import: z.string().describe('The import id, from traffic_imports.') }),
    async run(input, { orgId }) {
      const item = await getTrafficImport(services().db, orgId, String(input.import))
      if (!item) throw new Error('No such import: see traffic_imports for the ids.')
      await removeImport(orgId, item)
      return done('deleted', { id: item.id, firstDay: item.firstDay, lastDay: item.lastDay })
    },
  },
]
