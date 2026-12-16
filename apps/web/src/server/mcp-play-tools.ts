import { listConnectionApps, listOrgApps, listProjects } from '@octadash/db'
import { z } from 'zod'
import { isDay, type PeriodChoice, type Preset } from '@/lib/period'
import { services } from './context'
import { oneProduct, panelUrl, slugOf, type Tool } from './mcp-shared'
import { lastOf, loadPlay, PLAY_ERRORS, playConnections, playDetails, vitalsRate } from './play'
import { appState, rate, STORE_ERRORS, setAppsProduct } from './stores'

/**
 * The tools for Google Play: the store listing funnel of a product's Android
 * apps, installs, vitals by version, ratings and reviews, and the product
 * each app belongs to. Connecting takes the service account's JSON key, so it
 * stays in the panel (panel_page google_play_keys).
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
/** A vitals share (0 to 1) as a percent with three decimals. */
const pct = (value: number | null) => (value === null ? null : Math.round(value * 100_000) / 1000)

function choiceOf(input: { period?: unknown; from?: unknown; to?: unknown }): PeriodChoice {
  const from = typeof input.from === 'string' ? input.from : undefined
  const to = typeof input.to === 'string' ? input.to : undefined
  if (isDay(from) && isDay(to)) {
    return from <= to ? { id: 'custom', from, to } : { id: 'custom', from: to, to: from }
  }
  return { id: (input.period as Preset | undefined) ?? '30d' }
}

const HOW_TO_CONNECT = `the person connects one at ${'{integrations}'}: the JSON key of a service account with "View app information and download bulk reports" in Play Console, and the Cloud Storage URI of the reports bucket; never in the chat.`

async function oneConnection(orgId: string, chosen: unknown) {
  const all = await playConnections(orgId)
  if (all.length === 0)
    throw new Error(
      `No Google Play account is connected; ${HOW_TO_CONNECT.replace('{integrations}', page('/settings/integrations'))}`,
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

export const PLAY_TOOLS: Tool[] = [
  {
    name: 'google_play',
    needs: [['traffic', 'read']],
    title: 'Google Play',
    description:
      "Google Play of a product's Android apps, from the Play Console reports bucket and Android vitals: the store listing funnel by day (visitors, acquisitions, conversion) against the period before, by country and by traffic source; installs, uninstalls and devices with the app; crash and ANR rates (share of users, percent) and crash and ANR counts, overall and by version code; the average rating, new reviews (newest first, with text) and the top crash and ANR issues. Google writes each day 3 to 7 days late, so dataThrough says the last day there is. Without a product, every product's apps together. Also lists every app of every Google Play account with its product and state (noProduct: not read; waiting: the bucket has no file for it yet, usual before launch; failing: nothing read yet and why; reading; gone), so set_play_app_product can give an app its product, and each account's state (vitalsNotice says when the Reporting API is off).",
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
      const { db } = services()
      const [connections, all, orgApps] = await Promise.all([
        playConnections(orgId),
        listProjects(db, orgId),
        listOrgApps(db, orgId),
      ])
      const chosen = input.product ? await oneProduct(orgId, String(input.product)) : null
      const data = await loadPlay(
        orgId,
        chosen ? [chosen.id] : all.map((p) => p.id),
        choiceOf(input),
      )
      const t = data.totals
      const p = data.previous
      const through = data.apps
        .map((a) => a.dataThrough)
        .filter((d): d is string => Boolean(d))
        .sort()
        .at(-1)
      const active = lastOf(data.days, (d) => d.activeDevices)
      const rating = lastOf(data.days, (d) => d.rating)
      const ids = new Set(connections.map((c) => c.id))
      return {
        period: { from: data.period.days.from, to: data.period.days.to },
        previous: { from: data.period.previousDays.from, to: data.period.previousDays.to },
        dataThrough: through ?? null,
        ...(chosen ? { page: page(`/p/${chosen.slug}/traffic/play`) } : {}),
        funnel: {
          visitors: t.visitors,
          acquisitions: t.acquisitions,
          conversionPct: rate(t.acquisitions, t.visitors),
          before: {
            visitors: p.visitors,
            acquisitions: p.acquisitions,
            conversionPct: rate(p.acquisitions, p.visitors),
          },
          note: 'Visitors are people without the app who opened the store listing, counted per day.',
        },
        installs: {
          installs: t.installs,
          uninstalls: t.uninstalls,
          devicesWithApp: active ? { value: active.value, day: active.day } : null,
          before: { installs: p.installs, uninstalls: p.uninstalls },
        },
        stability: {
          crashRatePct: pct(vitalsRate(data.days, 'crashRate')),
          anrRatePct: pct(vitalsRate(data.days, 'anrRate')),
          crashes: t.crashes,
          anrs: t.anrs,
          before: {
            crashRatePct: pct(vitalsRate(data.previousDays, 'crashRate')),
            anrRatePct: pct(vitalsRate(data.previousDays, 'anrRate')),
            crashes: p.crashes,
            anrs: p.anrs,
          },
          note: 'Rates are the share of each day users who saw at least one crash or ANR (Android vitals), weighted by users. Google flags above 1.09% user-perceived crashes or 0.47% user-perceived ANRs.',
        },
        ratings: {
          averageRating: rating ? { value: rating.value, day: rating.day } : null,
          newReviews: t.reviews,
          averageStarsOfNewReviews:
            t.reviews > 0 ? Math.round((t.stars / t.reviews) * 100) / 100 : null,
        },
        days: data.days,
        byCountry: data.countries.slice(0, 30),
        bySource: data.sources,
        versions: data.versions.map(({ crashRate, anrRate, ...v }) => ({
          ...v,
          crashRatePct: pct(crashRate),
          anrRatePct: pct(anrRate),
        })),
        reviews: data.reviews,
        topIssues: data.issues,
        apps: orgApps
          .filter((a) => ids.has(a.connectionId))
          .filter((a) => !chosen || a.projectId === chosen.id || !a.projectId)
          .map((a) => ({
            account: a.connectionId,
            packageName: a.id,
            name: a.name,
            product: a.projectId ? slugOf(all, a.projectId) : null,
            state: appState(a),
            dataThrough: a.dataThrough,
            lastRead: a.importedAt?.toISOString() ?? null,
            ...(a.requestError ? { error: a.requestError } : {}),
          })),
        accounts: connections.map((c) => {
          const details = playDetails(c)
          return {
            id: c.id,
            name: c.name,
            serviceAccount: details.email,
            bucket: `gs://${details.bucket}`,
            state: c.status,
            lastRead: c.synced_at?.toISOString() ?? null,
            error: c.last_error,
            ...(c.notice ? { vitalsNotice: c.notice } : {}),
            page: page(`/settings/integrations/${c.id}`),
          }
        }),
        ...(connections.length === 0
          ? {
              connect: `No Google Play account yet; ${HOW_TO_CONNECT.replace('{integrations}', page('/settings/integrations'))}`,
            }
          : {}),
      }
    },
  },
  {
    name: 'set_play_app_product',
    needs: [['traffic', 'write']],
    writes: true,
    title: 'Give a Google Play app its product',
    description:
      'Says which product an Android app of a Google Play account belongs to, as the product picker on the account page does. With a product, Octadash reads its bucket files and vitals at the next read (within three hours); an app with no data yet (internal testing) waits until Google writes its first files. product null stops reading the app; what was read stays. Apps by package name (com.example.app) or by name, from google_play.',
    input: z.object({
      account: z
        .string()
        .optional()
        .describe('The Google Play account (id or name); optional when there is only one.'),
      apps: z
        .array(z.string().min(1))
        .min(1)
        .max(200)
        .describe('The apps, by package name or by name (a name must be unique in the account).'),
      product: z.string().nullable().describe('The product (name or slug), or null for none.'),
    }),
    async run(input, { orgId }) {
      const connection = await oneConnection(orgId, input.account)
      const apps = await listConnectionApps(services().db, connection.id)
      const ids: string[] = []
      for (const wanted of input.apps as string[]) {
        const byId = apps.find((a) => a.id === wanted.trim())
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
              ? `Several apps are named "${wanted}": use their package names (${named.map((a) => a.id).join(', ')}).`
              : `No app "${wanted}" in ${connection.name}. Apps: ${apps.map((a) => a.id).join(', ') || 'none'}. A package Google does not list yet can be typed on the account page (${page(`/settings/integrations/${connection.id}`)}), in Change.`,
          )
        ids.push((named[0] as (typeof named)[number]).id)
      }
      const result = await setAppsProduct(
        orgId,
        connection.id,
        ids,
        (input.product as string | null) || null,
      )
      if (!result.ok)
        throw new Error(
          result.error === 'notFound' ? PLAY_ERRORS.notFound : STORE_ERRORS[result.error],
        )
      return {
        changed: result.changed,
        product: input.product ?? null,
        readsAt: 'the next read, within three hours',
      }
    },
  },
]
