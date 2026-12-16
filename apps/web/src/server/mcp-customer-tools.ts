import { allows, currencyDigits } from '@octadash/db'
import { z } from 'zod'
import type { PeriodChoice, Preset } from '@/lib/period'
import { type CustomerRow, loadCustomer, loadCustomers } from './customers'
import { oneProduct, oneProductInput, type Tool } from './mcp-shared'

/**
 * Customers (B2B accounts): the ones a product names with `$customer` or
 * PostHog groups, what each did, what broke for it and, with a token that
 * reads Costs, what it paid and cost. Read only.
 */

const dayInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const periodInput = {
  period: z
    .enum(['today', 'month', '7d', '30d'])
    .default('month')
    .describe(
      'today, month (this calendar month, default), 7d or 30d. from and to choose days instead.',
    ),
  from: dayInput.optional().describe('First day of a range, YYYY-MM-DD, with to.'),
  to: dayInput.optional().describe('Last day of a range, YYYY-MM-DD, included.'),
}

function choiceOf(input: { period?: unknown; from?: unknown; to?: unknown }): PeriodChoice {
  const from = typeof input.from === 'string' ? input.from : undefined
  const to = typeof input.to === 'string' ? input.to : undefined
  if (from && to)
    return from <= to ? { id: 'custom', from, to } : { id: 'custom', from: to, to: from }
  return { id: (input.period as Preset | undefined) ?? 'month' }
}

const oneDecimal = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)

function shape(row: CustomerRow, money: boolean, major: (minor: number) => number) {
  return {
    id: row.id,
    name: row.name,
    events: row.events,
    people: row.people,
    errors: row.errors,
    issues: row.issues,
    lastSeen: row.lastSeen?.toISOString() ?? null,
    inactive: row.inactive,
    ...(money
      ? {
          revenue: major(row.revenue),
          cost: major(row.cost),
          profit: major(row.profit),
          marginPercent: oneDecimal(row.margin),
        }
      : {}),
  }
}

export const CUSTOMER_TOOLS: Tool[] = [
  {
    name: 'customers',
    needs: [['usage', 'read']],
    title: 'Customers',
    description:
      "A product's customers (B2B accounts): each one the app names with $customer on its events (or PostHog's $groups), with its events, people, errors and the last time it was seen in the period, the busiest first. inactive: seen in the last 90 days, quiet for the last 14. With a token that reads Costs, also revenue, cost, profit and margin per customer, the same numbers as Costs (amounts in the organization currency). only_inactive lists just the inactive ones.",
    input: z.object({
      product: oneProductInput,
      ...periodInput,
      only_inactive: z.boolean().default(false).describe('Only the inactive customers.'),
    }),
    async run(input, { orgId, scopes }) {
      const project = await oneProduct(orgId, input.product as string)
      const data = await loadCustomers(orgId, project, { period: choiceOf(input) })
      const money = allows(scopes, 'costs', 'read')
      const major = (minor: number) => minor / 10 ** currencyDigits(data.currency)
      const rows = input.only_inactive ? data.accounts.filter((a) => a.inactive) : data.accounts
      return {
        product: project.slug,
        ...(money ? { currency: data.currency } : {}),
        period: data.period,
        customers: rows.length,
        inactive: data.inactive,
        complete: data.complete,
        list: rows.slice(0, 200).map((row) => shape(row, money, major)),
        ...(rows.length > 200 ? { listed: 200 } : {}),
      }
    },
  },
  {
    name: 'customer',
    needs: [['usage', 'read']],
    title: 'One customer',
    description:
      'One customer of a product, by the id the app sends as $customer: its events, people and errors in the period, day by day, its events by name, the error issues that hit it (ids for issue_details), whether it is inactive, and with a token that reads Costs its revenue, cost, profit and margin.',
    input: z.object({
      product: oneProductInput,
      customer: z
        .string()
        .min(1)
        .max(200)
        .describe('The id the app sends as $customer, from customers.'),
      ...periodInput,
    }),
    async run(input, { orgId, scopes }) {
      const project = await oneProduct(orgId, input.product as string)
      const data = await loadCustomer(orgId, project, String(input.customer).trim(), {
        period: choiceOf(input),
      })
      const money = allows(scopes, 'costs', 'read')
      const major = (minor: number) => minor / 10 ** currencyDigits(data.currency)
      return {
        product: project.slug,
        ...(money ? { currency: data.currency } : {}),
        period: data.period,
        customer: shape(data.account, money, major),
        days: data.days,
        events: data.events.map((e) => ({
          event: e.event,
          count: e.count,
          people: e.people,
          last: e.last?.toISOString() ?? null,
        })),
        issues: data.issues.map((i) => ({
          id: i.id,
          type: i.type,
          value: i.value,
          count: i.count,
          last: i.last?.toISOString() ?? null,
        })),
        complete: data.complete,
      }
    },
  },
]
