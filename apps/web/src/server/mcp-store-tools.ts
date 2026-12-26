import {
  appsInSales,
  listConnectionApps,
  listConnections,
  listOrgApps,
  listProjects,
  listStoreVendors,
} from '@octadash/db'
import { isStoreIntegration } from '@octadash/integrations'
import { z } from 'zod'
import { isDay, type PeriodChoice, type Preset } from '@/lib/period'
import { services } from './context'
import { oneProduct, panelUrl, slugOf, type Tool } from './mcp-shared'
import {
  addVendorNumber,
  appState,
  loadStore,
  rate,
  removeStore,
  removeVendorNumber,
  STORE_ERRORS,
  setAppsProduct,
  storeConnections,
} from './stores'

/**
 * The tools for app stores (App Store Connect): the store funnel of a
 * product's apps, where downloads come from, usage and crashes by version,
 * and the product each app belongs to. Connecting takes Apple's .p8 key, so
 * it stays in the panel (panel_page app_store_keys).
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

function choiceOf(input: { period?: unknown; from?: unknown; to?: unknown }): PeriodChoice {
  const from = typeof input.from === 'string' ? input.from : undefined
  const to = typeof input.to === 'string' ? input.to : undefined
  if (isDay(from) && isDay(to)) {
    return from <= to ? { id: 'custom', from, to } : { id: 'custom', from: to, to: from }
  }
  return { id: (input.period as Preset | undefined) ?? '30d' }
}

async function oneConnection(orgId: string, chosen: unknown) {
  const all = await storeConnections(orgId)
  if (all.length === 0)
    throw new Error(
      `No App Store Connect account is connected. The person connects one at ${page('/settings/integrations')} (Issuer ID, Key ID and the .p8 file of a Team key with the Admin role; never in the chat).`,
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

export const STORE_TOOLS: Tool[] = [
  {
    name: 'app_store',
    needs: [['traffic', 'read']],
    title: 'App Store',
    description:
      "The App Store of a product's iOS apps, from Apple's Analytics Reports: the store funnel by day (impressions, product page views, first-time downloads and redownloads) with the rate of each step and the conversion from impression to download, against the period before; downloads by country and by source (App Store search, browse, web or app referrer); sessions, devices and crashes by app version; installs and deletions. Apple makes each day one or two days late, so dataThrough says the last day there is. Without a product, every product's apps together. Also lists every app of every App Store Connect account with its product and state (noProduct: not read; waiting: Apple is making the first reports, one or two days; failing: Apple refused them, the key must be a Team key with the Admin role; reading; gone), so set_store_app_product can give an app its product. What the apps sold is in money and result: each account says its vendor numbers and how reading their sales reports goes, and each app who counts its in-app purchases (inAppPurchasesFrom: apple, revenuecat when a RevenueCat account already brings them, unknown while RevenueCat has not answered) and whether those reports list it (inSalesReports false: it sells under another vendor number, add it with set_store_vendor_numbers).",
    input: z.object({
      product: z.string().optional().describe('Product slug or name. Leave out for every product.'),
      period: z
        .enum(['7d', '30d', 'month'])
        .default('30d')
        .describe('7d, 30d (default) or month. from and to choose days instead.'),
      from: day.optional().describe('First day of a range, YYYY-MM-DD, with to.'),
      to: day.optional().describe('Last day of a range, YYYY-MM-DD, included.'),
    }),
    async run(input, { orgId }) {
      const { db, clickhouse } = services()
      const [connections, all, orgApps] = await Promise.all([
        storeConnections(orgId),
        listProjects(db, orgId),
        listOrgApps(db, orgId),
      ])
      const chosen = input.product ? await oneProduct(orgId, String(input.product)) : null
      const data = await loadStore(
        orgId,
        chosen ? [chosen.id] : all.map((p) => p.id),
        choiceOf(input),
      )
      const sales = new Map(
        await Promise.all(
          connections.map(
            async (c) =>
              [
                c.id,
                {
                  vendors: await listStoreVendors(db, c.id),
                  apps: await appsInSales(clickhouse, orgId, c.id).catch(() => null),
                },
              ] as const,
          ),
        ),
      )
      const t = data.totals
      const p = data.previous
      const downloads = t.firstDownloads + t.redownloads
      const downloadsBefore = p.firstDownloads + p.redownloads
      const through = data.apps
        .map((a) => a.dataThrough)
        .filter((d): d is string => Boolean(d))
        .sort()
        .at(-1)
      return {
        period: { from: data.period.days.from, to: data.period.days.to },
        previous: { from: data.period.previousDays.from, to: data.period.previousDays.to },
        dataThrough: through ?? null,
        ...(chosen ? { page: page(`/p/${chosen.slug}/traffic/store`) } : {}),
        funnel: {
          impressions: t.impressions,
          pageViews: t.pageViews,
          downloads,
          firstDownloads: t.firstDownloads,
          redownloads: t.redownloads,
          pageViewsPerImpressionPct: rate(t.pageViews, t.impressions),
          downloadsPerPageViewPct: rate(downloads, t.pageViews),
          conversionPct: rate(downloads, t.impressions),
          before: {
            impressions: p.impressions,
            pageViews: p.pageViews,
            downloads: downloadsBefore,
            conversionPct: rate(downloadsBefore, p.impressions),
          },
        },
        usage: {
          sessions: t.sessions,
          averageSessionSeconds: t.sessions > 0 ? Math.round(t.sessionSeconds / t.sessions) : null,
          averageDailyDevices:
            data.days.length > 0 ? Math.round(t.activeDevices / data.days.length) : null,
          crashes: t.crashes,
          installs: t.installs,
          deletions: t.deletions,
          before: { sessions: p.sessions, crashes: p.crashes },
          note: 'Sessions, devices and crashes count only people who share analytics with developers; Apple leaves out groups under 5.',
        },
        days: data.days,
        downloadsByCountry: data.countries
          .slice(0, 30)
          .map((r) => ({ country: r.value, downloads: r.totals[0] ?? 0 })),
        downloadsBySource: data.sources.map((r) => ({
          source: r.value,
          downloads: r.totals[0] ?? 0,
        })),
        versions: data.versions,
        apps: orgApps
          .filter((a) => connections.some((c) => c.id === a.connectionId))
          .filter((a) => !chosen || a.projectId === chosen.id || !a.projectId)
          .map((a) => ({
            account: a.connectionId,
            id: a.id,
            name: a.name,
            bundleId: a.bundleId,
            product: a.projectId ? slugOf(all, a.projectId) : null,
            state: appState(a),
            dataThrough: a.dataThrough,
            askedAppleAt: a.requestedAt?.toISOString() ?? null,
            inAppPurchasesFrom: a.iapBy,
            ...(sales.get(a.connectionId)?.vendors.length
              ? { inSalesReports: sales.get(a.connectionId)?.apps?.has(a.id) ?? null }
              : {}),
            ...(a.requestError ? { error: a.requestError } : {}),
          })),
        accounts: connections.map((c) => ({
          id: c.id,
          name: c.name,
          state: c.status,
          lastRead: c.synced_at?.toISOString() ?? null,
          error: c.last_error,
          vendorNumbers: (sales.get(c.id)?.vendors ?? []).map((v) => ({
            number: v.number,
            lastRead: v.readAt?.toISOString() ?? null,
            error: v.error,
          })),
          page: page(`/settings/integrations/${c.id}`),
        })),
        ...(connections.length === 0
          ? {
              connect: `No App Store Connect account yet. The person connects one at ${page('/settings/integrations')}; never ask for the key in the chat.`,
            }
          : {}),
      }
    },
  },
  {
    name: 'set_store_app_product',
    needs: [['traffic', 'write']],
    writes: true,
    title: 'Give an App Store app its product',
    description:
      "Says which product an App Store Connect app belongs to, as the product picker on the account page does. With a product, Octadash asks Apple right away for the app's reports (the past once, then every day); the first ones take one or two days. If Apple refuses (the key is not a Team key with the Admin role), the product stays saved, the error comes back and Octadash tries again every few hours. product null stops reading the app; what was read stays. App ids or names from app_store.",
    input: z.object({
      account: z
        .string()
        .optional()
        .describe('The App Store Connect account (id or name); optional when there is only one.'),
      apps: z
        .array(z.string().min(1))
        .min(1)
        .max(200)
        .describe('The apps, by Apple id or by name (a name must be unique in the account).'),
      product: z.string().nullable().describe('The product (name or slug), or null for none.'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.account)
      const apps = await listConnectionApps(services().db, connection.id)
      const ids: string[] = []
      for (const wanted of input.apps as string[]) {
        const byId = apps.find((a) => a.id === wanted)
        if (byId) {
          ids.push(byId.id)
          continue
        }
        const named = apps.filter(
          (a) => !a.goneAt && a.name.toLowerCase() === wanted.trim().toLowerCase(),
        )
        if (named.length !== 1)
          throw new Error(
            named.length > 1
              ? `Several apps are named "${wanted}": use their ids (${named.map((a) => a.id).join(', ')}).`
              : `No app "${wanted}" in ${connection.name}. Apps: ${apps.map((a) => a.name).join(', ') || 'none'}.`,
          )
        ids.push((named[0] as (typeof named)[number]).id)
      }
      const result = await setAppsProduct(
        orgId,
        connection.id,
        ids,
        (input.product as string | null) || null,
      )
      if (!result.ok) throw new Error(STORE_ERRORS[result.error])
      return {
        changed: result.changed,
        product: input.product ?? null,
        askedApple: result.requested,
        ...(result.requestError
          ? { appleRefused: `${result.requestError}. ${STORE_ERRORS.request}` }
          : {}),
      }
    },
  },
  {
    name: 'set_store_vendor_numbers',
    needs: [
      ['traffic', 'write'],
      ['money', 'write'],
    ],
    writes: true,
    title: 'Vendor numbers of an App Store Connect account',
    description:
      "Sets the vendor numbers of an App Store Connect account, as Sales on the account page does: the whole list, so one left out is removed and its sales leave Money. Octadash checks each new one with Apple, then reads its daily sales reports (the past year in a few minutes, then every day): paid apps and in-app purchases bought on any device, Apple Watch included, into money and result of each app's product. An account has one number per legal entity that sells: add them all. A vendor number is not a secret; the person finds it in App Store Connect, Payments and Financial Reports, at the top left. Without any, sales come from Apple's Analytics Reports, which leave out Apple Watch.",
    input: z.object({
      account: z
        .string()
        .optional()
        .describe('The App Store Connect account (id or name); optional when there is only one.'),
      vendorNumbers: z
        .array(z.string().min(1))
        .max(20)
        .describe('Every vendor number of the account, digits only; [] for none.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const connection = await oneConnection(orgId, input.account)
      const wanted = [
        ...new Set((input.vendorNumbers as string[]).map((n) => n.replace(/[\s#]/g, ''))),
      ]
      const known = (await listStoreVendors(db, connection.id)).map((v) => v.number)
      const refused: { number: string; error: string }[] = []
      for (const number of wanted.filter((n) => !known.includes(n))) {
        const result = await addVendorNumber(orgId, connection.id, number)
        if (!result.ok)
          refused.push({
            number,
            error: [result.message, STORE_ERRORS[result.error]].filter(Boolean).join('. '),
          })
      }
      for (const number of known.filter((n) => !wanted.includes(n)))
        await removeVendorNumber(orgId, connection.id, number)
      return {
        account: connection.name,
        vendorNumbers: (await listStoreVendors(db, connection.id)).map((v) => v.number),
        ...(refused.length > 0 ? { refused } : {}),
        note: 'Sales appear in money and result within a few minutes; app_store says how each number reads.',
      }
    },
  },
  {
    name: 'remove_store_connection',
    needs: [
      ['settings', 'write'],
      ['settings', 'delete'],
    ],
    deletes: true,
    title: 'Remove an App Store Connect, Google Play or Search Console account',
    description:
      'Removes an App Store Connect, Google Play or Search Console account as "Remove account" on its page does: its apps or sites and every row read from it (downloads, ratings, sales, searches) go, with the App Store sales it brought to money. The key stays valid at Apple, the service account at Google; remove them there too. Cannot be undone: confirm with the person first.',
    input: z.object({
      connection: z
        .string()
        .describe('The account (id or name), from app_store, google_play or search_console.'),
    }),
    async run(input, { orgId }) {
      const all = (await listConnections(services().db, orgId)).filter((c) =>
        isStoreIntegration(c.integration),
      )
      const wanted = String(input.connection).trim().toLowerCase()
      const found = all.filter((c) => c.id === wanted || c.name.toLowerCase() === wanted)
      if (found.length !== 1)
        throw new Error(
          all.length === 0
            ? 'No App Store Connect, Google Play or Search Console account is connected.'
            : `Name the account. Accounts: ${all.map((c) => `${c.name} (${c.id})`).join(', ')}.`,
        )
      const connection = found[0] as (typeof found)[number]
      const result = await removeStore(orgId, connection.id)
      if (!result.ok) throw new Error(STORE_ERRORS[result.error])
      return { removed: connection.name }
    },
  },
]
