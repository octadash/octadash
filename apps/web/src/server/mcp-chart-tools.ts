import {
  CHART_DISPLAYS,
  CHART_PERIODS,
  chartInputOf,
  EVENT_MEASURES,
  getChart,
  getOrganizationSettings,
  listMembers,
  METRIC_AGGS,
  moveChart,
} from '@octadash/db'
import { z } from 'zod'
import { CHART_ERRORS, chartData, chartOut, loadCharts, removeChart, saveChart } from './charts'
import { services } from './context'
import { done, oneProduct, oneProductInput, product, productsOf, type Tool } from './mcp-shared'

/**
 * Saved charts: a line, bars or one number over a product's own events or
 * metrics, as "Save as chart" makes them in the panel. They live with Product
 * usage: reading needs read on usage, saving write.
 */

const filters = z
  .array(
    z.object({
      property: z.string().max(200),
      op: z.enum(['is', 'is_not', 'contains', 'exists', 'missing', 'gt', 'lt']),
      value: z.union([z.string(), z.number(), z.boolean()]).optional(),
    }),
  )
  .max(10)

async function personName(orgId: string, userId: string) {
  const members = await listMembers(services().db, orgId)
  const me = members.find((m) => m.userId === userId)
  return me?.name?.trim() || 'AI app'
}

async function ownChart(orgId: string, id: string) {
  const chart = await getChart(services().db, orgId, id)
  if (!chart) throw new Error(`No chart "${id}": see charts for the ids.`)
  return chart
}

export const CHART_TOOLS: Tool[] = [
  {
    name: 'charts',
    needs: [['usage', 'read']],
    title: 'Saved charts and what they show',
    description:
      "The saved charts of the products (each product's Product usage page shows them; some also on the Overview and the TV), each with what it reads and its data now: a line per value of its split with points [time, value] per hour or day, and the total over its period. An event chart measures count, people (distinct) or the sum of a number property; a metric chart one reading of the metric (avg, max, increase...).",
    input: z.object({
      product,
      chart: z.string().optional().describe('One chart id, to read only it.'),
    }),
    async run(input, { orgId }) {
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const slugs = new Map(all.map((p) => [p.id, p]))
      if (input.chart) {
        const chart = await ownChart(orgId, String(input.chart))
        const settings = await getOrganizationSettings(services().db, orgId)
        const data = await chartData(chart, settings.timeZone)
        return { charts: [chartOut(data, slugs.get(chart.projectId))] }
      }
      const list = await loadCharts(
        orgId,
        scope.map((p) => p.id),
      )
      return { charts: list.map((d) => chartOut(d, slugs.get(d.chart.projectId))) }
    },
  },
  {
    name: 'save_chart',
    writes: true,
    needs: [['usage', 'write']],
    title: 'Save a chart',
    description:
      "Saves a chart on a product, or changes one (id), as \"Save as chart\" does in the panel: over one event (event) or one metric (metric). Event measures: count, people (distinct people), sum (of the number property `property`). Metric measures: avg, max, min, last for gauges; increase, rate for counters; dist_avg, count for histograms. filters keep only matching events (or metric points by attribute); by splits it into a line per value (the 8 most common, then 'other'). display: line, bar or number (one total). period: today, 24h, 7d, 30d or month, always ending now. onOverview and onTv also show it there. At most 30 per product. Only Octadash's own data: there is no free query.",
    input: z.object({
      product: oneProductInput,
      id: z.string().optional().describe('A chart to change; leave out to make a new one.'),
      name: z.string().min(1).max(80),
      event: z.string().max(200).optional().describe('The event it reads (or metric).'),
      metric: z.string().max(200).optional().describe('The metric it reads (or event).'),
      measure: z.enum([...EVENT_MEASURES, ...METRIC_AGGS]).optional(),
      property: z.string().max(200).optional().describe('The number property a sum adds up.'),
      filters: filters.optional(),
      by: z
        .string()
        .max(200)
        .optional()
        .describe('A property (event) or attribute (metric) to split by.'),
      display: z.enum(CHART_DISPLAYS).optional(),
      period: z.enum(CHART_PERIODS).optional(),
      onOverview: z.boolean().optional(),
      onTv: z.boolean().optional(),
    }),
    async run(input, { orgId, userId }) {
      const project = await oneProduct(orgId, String(input.product))
      if (Boolean(input.event) === Boolean(input.metric)) {
        throw new Error('Give event or metric: the one thing the chart reads.')
      }
      const source = input.metric ? 'metric' : 'event'
      const raw = (input.filters as { property: string; op: string; value?: unknown }[]) ?? []
      const chart = chartInputOf({
        ...input,
        source,
        subject: input.metric ?? input.event,
        measure: input.measure ?? (source === 'event' ? 'count' : 'avg'),
        filters: raw.map((f) => ({ ...f, value: String(f.value ?? '') })),
      })
      const result = await saveChart(
        orgId,
        project.id,
        chart,
        await personName(orgId, userId),
        (input.id as string | undefined) ?? null,
      )
      if (!result.ok) throw new Error(CHART_ERRORS[result.error])
      return done(input.id ? 'changed' : 'saved', {
        id: result.chart.id,
        product: project.slug,
        page: `/p/${project.slug}/usage#saved-charts-title`,
      })
    },
  },
  {
    name: 'move_chart',
    writes: true,
    needs: [['usage', 'write']],
    title: 'Move a chart up or down',
    description: "Moves a saved chart one place up or down in its product's list.",
    input: z.object({
      chart: z.string().describe('The chart id, from charts.'),
      direction: z.enum(['up', 'down']),
    }),
    async run(input, { orgId }) {
      const chart = await ownChart(orgId, String(input.chart))
      const moved = await moveChart(
        services().db,
        orgId,
        chart.id,
        input.direction === 'up' ? 'up' : 'down',
      )
      return done(moved ? 'moved' : 'already there', { id: chart.id })
    },
  },
  {
    name: 'delete_chart',
    deletes: true,
    needs: [
      ['usage', 'write'],
      ['usage', 'delete'],
    ],
    title: 'Delete a chart',
    description: 'Deletes a saved chart. Only the chart: the events and metrics stay.',
    input: z.object({ chart: z.string().describe('The chart id, from charts.') }),
    async run(input, { orgId }) {
      const chart = await ownChart(orgId, String(input.chart))
      await removeChart(orgId, chart.id)
      return done('deleted', { id: chart.id, name: chart.name })
    },
  },
]
