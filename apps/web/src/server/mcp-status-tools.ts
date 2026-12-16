import {
  addStatusUpdate,
  checkMaintenance,
  countStatusSubscribers,
  createStatusIncident,
  createStatusPage,
  deleteMaintenance,
  deleteStatusIncident,
  deleteStatusPage,
  deleteStatusSubscriber,
  endMaintenance,
  getOrganizationSettings,
  getStatusPage,
  listChannels,
  listGroups,
  listMaintenance,
  listOrgMonitors,
  listStatusIncidents,
  listStatusPages,
  listStatusSubscribers,
  MAINTENANCE_REPEATS,
  type MaintenanceRepeat,
  type MaintenanceTarget,
  normalizeEmail,
  STATUS_DOMAIN,
  STATUS_HISTORY_DAYS,
  STATUS_IMPACTS,
  STATUS_LOCALES,
  STATUS_SLUG,
  STATUS_STATES,
  type StatusImpact,
  type StatusPageLocale,
  type StatusState,
  saveMaintenance,
  setStatusComponents,
  setStatusEmailChannel,
  updateStatusPage,
} from '@octadash/db'
import { isEmailIntegration } from '@octadash/integrations'
import { z } from 'zod'
import { localToInstant } from '@/lib/maintenance'
import { services } from './context'
import { tellLive } from './live'
import { oneProduct, panelUrl, type Tool } from './mcp-shared'
import { forgetPublicStatus } from './status-page'

/**
 * Status pages and maintenance windows, as in Settings › Status pages and
 * Settings › Maintenance. Pages and windows need Monitors; writing incidents
 * on a page needs Alerts, like taking an emergency.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const base = () => panelUrl(services().env.OCTADASH_URL)

function uuidOf(value: unknown, what: string) {
  const id = String(value ?? '').trim()
  if (!UUID.test(id)) throw new Error(`Give the ${what} id, as the list tools return it.`)
  return id
}

async function pageOf(orgId: string, value: unknown) {
  const page = await getStatusPage(services().db, orgId, uuidOf(value, 'status page'))
  if (!page) throw new Error('No such status page. list_status_pages lists them.')
  return page
}

/** A monitor by id or name; with a product, only that product's. */
async function monitorOf(orgId: string, value: string, productName?: string) {
  const monitors = await listOrgMonitors(services().db, orgId)
  const product = productName ? await oneProduct(orgId, productName) : null
  const pool = product ? monitors.filter((m) => m.project_id === product.id) : monitors
  const wanted = value.trim().toLowerCase()
  const found = pool.filter((m) => m.id === wanted || m.name.toLowerCase() === wanted)
  if (found.length === 1 && found[0]) return found[0]
  if (found.length > 1)
    throw new Error(`More than one monitor is called "${value}": name the product, or use the id.`)
  throw new Error(`No monitor "${value}"${product ? ` in ${product.slug}` : ''}.`)
}

const pageUrl = (page: { slug: string; domain: string | null; published: boolean }) =>
  page.published && page.domain ? `https://${page.domain}` : `${base()}/status/${page.slug}`

/**
 * A time: an ISO instant with its offset (`2026-12-20T02:00:00-03:00`), or
 * a wall clock (`2026-12-20T02:00`) read in the organization's time zone.
 */
function timeOf(value: string, timeZone: string, what: string) {
  const text = value.trim()
  const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text) ? localToInstant(text, timeZone) : null
  const at = local ?? (/[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? new Date(text) : null)
  if (!at || Number.isNaN(at.getTime()))
    throw new Error(
      `Give ${what} as 2026-12-20T02:00 (in the organization's time zone, ${timeZone}) or as an ISO time with its offset.`,
    )
  return at
}

const PAGE_ERRORS: Record<string, string> = {
  slug: 'Another status page already uses this address (slug).',
  domain: 'Another status page already uses this domain.',
  missing: 'No such status page.',
}

const TOOLS: Tool[] = [
  {
    name: 'list_status_pages',
    needs: [['monitors', 'read']],
    title: 'List status pages',
    description:
      "The organization's public status pages: what each covers (a product or a group), its address, whether it is published, the systems it shows (each a monitor under a public name) and its open incidents. With `page`, also its incidents of the last 90 days with every update.",
    input: z.object({
      page: z.string().optional().describe('A status page id, for its incidents.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      if (input.page) {
        const page = await pageOf(orgId, input.page)
        const incidents = await listStatusIncidents(
          db,
          orgId,
          { id: page.id, monitorIds: page.components.map((c) => c.monitor_id) },
          new Date(Date.now() - STATUS_HISTORY_DAYS * 86_400_000),
        )
        const names = new Map(page.components.map((c) => [c.monitor_id, c.name]))
        return {
          id: page.id,
          title: page.title,
          url: pageUrl(page),
          published: page.published,
          incidents: incidents.map((i) => ({
            id: i.id,
            title: i.title,
            impact: i.impact,
            state: i.state,
            startedAt: i.startedAt,
            resolvedAt: i.resolvedAt,
            ...(i.emergencyId ? { emergency: i.emergencyId } : {}),
            affects: i.monitorIds.flatMap((m) => names.get(m) ?? []),
            updates: i.updates.map((u) => ({ state: u.state, message: u.body, at: u.at })),
          })),
          manage: `${base()}/settings/status-pages/${page.id}`,
        }
      }
      const pages = await listStatusPages(db, orgId)
      const [details, counts, channels] = await Promise.all([
        Promise.all(pages.map((p) => getStatusPage(db, orgId, p.id))),
        countStatusSubscribers(
          db,
          pages.map((p) => p.id),
        ),
        listChannels(db, orgId),
      ])
      return {
        pages: details.flatMap((page) =>
          page
            ? [
                {
                  id: page.id,
                  title: page.title,
                  covers: page.project_name
                    ? { product: page.project_slug }
                    : { group: page.group_slug },
                  url: pageUrl(page),
                  slug: page.slug,
                  domain: page.domain,
                  locale: page.locale,
                  published: page.published,
                  openIncidents: page.open_incidents ?? 0,
                  emailUpdates: page.email_channel_id
                    ? {
                        channel:
                          channels.find((c) => c.id === page.email_channel_id)?.name ??
                          page.email_channel_id,
                        subscribers: counts.get(page.id) ?? { confirmed: 0, pending: 0 },
                      }
                    : null,
                  systems: page.components.map((c) => {
                    const monitor = page.monitors.find((m) => m.id === c.monitor_id)
                    return {
                      name: c.name,
                      section: c.section || null,
                      monitor: monitor?.name ?? c.monitor_id,
                      monitorId: c.monitor_id,
                    }
                  }),
                  notShown: page.monitors
                    .filter((m) => !page.components.some((c) => c.monitor_id === m.id))
                    .map((m) => ({ monitor: m.name, monitorId: m.id })),
                },
              ]
            : [],
        ),
        ...(pages.length === 0
          ? { note: 'No status pages yet: save_status_page creates one.' }
          : {}),
      }
    },
  },
  {
    name: 'save_status_page',
    needs: [['monitors', 'write']],
    title: 'Create or change a status page',
    description:
      'Creates a public status page for one product or one group (it starts as an unpublished draft showing every monitor under its own name), or changes one by id: title, text under the title, language, address, own domain, published, and the systems it shows. Monitor names are often internal: give `systems` with the names customers understand before publishing. A published page is public to anyone with the address; confirm with the person before publishing.',
    input: z.object({
      id: z.string().optional().describe('The page id, from list_status_pages, to change one.'),
      product: z.string().optional().describe('For a new page: the product slug or name.'),
      group: z.string().optional().describe('For a new page: the group slug or name instead.'),
      title: z.string().max(100).optional(),
      intro: z.string().max(1000).optional().describe('Text under the title; empty removes it.'),
      locale: z.enum(STATUS_LOCALES as [StatusPageLocale, ...StatusPageLocale[]]).optional(),
      slug: z.string().optional().describe('The address: /status/<slug>.'),
      domain: z
        .string()
        .optional()
        .describe(
          'Own domain such as status.example.com; empty removes it. Its DNS (a CNAME to the panel) and the certificate are set up by the person.',
        ),
      published: z.boolean().optional(),
      emailChannel: z
        .string()
        .optional()
        .describe(
          "The organization's email channel (id or name, from list_channels) that sends updates to the page's subscribers; empty turns subscriptions off. Without one the page takes no subscribers.",
        ),
      systems: z
        .array(
          z.object({
            monitor: z.string().describe('Monitor id or name, from list_status_pages.'),
            name: z.string().max(80).describe('The name customers see.'),
            section: z.string().max(80).optional(),
          }),
        )
        .optional()
        .describe('Replaces the systems shown, in this order. A monitor left out never shows.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      let id = input.id ? uuidOf(input.id, 'status page') : null
      if (!id) {
        if (!input.title) throw new Error('Give the title of the new page.')
        let scope: { projectId: string } | { groupId: string }
        if (input.group) {
          const wanted = String(input.group).trim().toLowerCase()
          const group = (await listGroups(db, orgId)).find(
            (g) => g.slug === wanted || g.name.toLowerCase() === wanted,
          )
          if (!group) throw new Error(`No group "${input.group}".`)
          scope = { groupId: group.id }
        } else if (input.product) {
          scope = { projectId: (await oneProduct(orgId, String(input.product))).id }
        } else throw new Error('Name the product or the group the page shows.')
        id = await createStatusPage(db, orgId, {
          title: String(input.title),
          scope,
          locale: (input.locale as StatusPageLocale | undefined) ?? 'en',
        })
        if (!id) throw new Error('That product or group is not in this organization.')
      }
      const page = await pageOf(orgId, id)
      const has = (key: string) => input[key] !== undefined
      if (['intro', 'slug', 'domain', 'published', 'locale', 'title'].some(has)) {
        const slug = has('slug') ? String(input.slug).trim().toLowerCase() : page.slug
        if (!STATUS_SLUG.test(slug))
          throw new Error('The slug takes 2 to 63 lower case letters, numbers and hyphens.')
        const domain = has('domain')
          ? String(input.domain)
              .trim()
              .toLowerCase()
              .replace(/^https?:\/\//, '')
              .replace(/\/.*$/, '') || null
          : page.domain
        if (domain && !STATUS_DOMAIN.test(domain))
          throw new Error('Give a domain such as status.example.com.')
        if (domain && domain === new URL(services().env.OCTADASH_URL).hostname)
          throw new Error("That is the panel's own domain.")
        const result = await updateStatusPage(db, orgId, page.id, {
          title: has('title') ? String(input.title) : page.title,
          intro: has('intro') ? String(input.intro) || null : page.intro,
          locale: (input.locale as StatusPageLocale | undefined) ?? page.locale,
          slug,
          domain,
          published: has('published') ? Boolean(input.published) : page.published,
        })
        if (result !== 'ok') throw new Error(PAGE_ERRORS[result])
      }
      if (has('emailChannel')) {
        const wanted = String(input.emailChannel).trim().toLowerCase()
        let channelId: string | null = null
        if (wanted) {
          const channel = (await listChannels(db, orgId)).find(
            (c) => c.id === wanted || c.name.toLowerCase() === wanted,
          )
          if (!channel || !isEmailIntegration(channel.integration))
            throw new Error('Name an email channel (SMTP or Resend) from list_channels.')
          channelId = channel.id
        }
        await setStatusEmailChannel(db, orgId, page.id, channelId)
      }
      if (Array.isArray(input.systems)) {
        const systems = input.systems as { monitor: string; name: string; section?: string }[]
        const allowed = new Map(page.monitors.map((m) => [m.id, m]))
        const components = await Promise.all(
          systems.map(async (s) => {
            const monitor = await monitorOf(orgId, s.monitor)
            if (!allowed.has(monitor.id))
              throw new Error(`"${monitor.name}" is not a monitor of what this page covers.`)
            if (!s.name.trim()) throw new Error('Each system needs a name.')
            return { monitorId: monitor.id, name: s.name, section: s.section ?? '' }
          }),
        )
        await setStatusComponents(db, orgId, page.id, components)
      }
      const saved = await pageOf(orgId, page.id)
      return {
        id: saved.id,
        title: saved.title,
        url: pageUrl(saved),
        published: saved.published,
        systems: saved.components.map((c) => ({ name: c.name, section: c.section || null })),
        emailUpdates: Boolean(saved.email_channel_id),
        ...(saved.domain
          ? {
              domain: saved.domain,
              domainSetup: `Point a CNAME of ${saved.domain} to ${new URL(services().env.OCTADASH_URL).hostname} and add the domain to the panel's web service so it gets a certificate.`,
            }
          : {}),
        manage: `${base()}/settings/status-pages/${saved.id}`,
      }
    },
  },
  {
    name: 'delete_status_page',
    needs: [
      ['monitors', 'write'],
      ['monitors', 'delete'],
    ],
    title: 'Delete a status page',
    description:
      'Deletes a status page and the incidents written on it; its address stops working. Monitors and emergencies stay. This cannot be undone: confirm with the person first.',
    input: z.object({ id: z.string().describe('The page id, from list_status_pages.') }),
    deletes: true,
    async run(input, { orgId }) {
      const page = await pageOf(orgId, input.id)
      await deleteStatusPage(services().db, orgId, page.id)
      return { deleted: page.title }
    },
  },
  {
    name: 'post_status_update',
    needs: [['alerts', 'write']],
    title: 'Write an incident or an update on a status page',
    description:
      'What customers read on a status page, published at once as the person who approved this app. Without `incident`: a new incident on `page` (title, impact, state, message, the systems it affects, optionally the emergency it comes from). With `incident`: an update to it; state resolved ends it. Write for customers, never internal details, and confirm the text with the person first.',
    input: z.object({
      page: z.string().optional().describe('For a new incident: the page id.'),
      incident: z.string().optional().describe('For an update: the incident id.'),
      title: z.string().max(200).optional().describe('New incident: what customers notice.'),
      impact: z
        .enum(STATUS_IMPACTS as [StatusImpact, ...StatusImpact[]])
        .optional()
        .describe('minor (slower, partly broken), major (a main feature down), critical (down).'),
      state: z.enum(STATUS_STATES as [StatusState, ...StatusState[]]),
      message: z.string().min(1).max(5000),
      affects: z
        .array(z.string())
        .optional()
        .describe('New incident: monitor ids or names of systems the page shows.'),
      emergency: z.string().optional().describe('The emergency id it comes from, if any.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const state = input.state as StatusState
      const message = String(input.message).trim()
      if (input.incident) {
        const ok = await addStatusUpdate(
          db,
          orgId,
          uuidOf(input.incident, 'incident'),
          { state, body: message },
          userId,
        )
        if (!ok) throw new Error('No such incident.')
        return { incident: input.incident, state, posted: true }
      }
      const page = await pageOf(orgId, input.page)
      if (!input.title) throw new Error('Give the title of the new incident.')
      const affects = await Promise.all(
        ((input.affects as string[] | undefined) ?? []).map(async (m) => {
          const monitor = await monitorOf(orgId, m)
          if (!page.monitors.some((x) => x.id === monitor.id))
            throw new Error(`"${monitor.name}" is not a monitor of what this page covers.`)
          return monitor.id
        }),
      )
      const id = await createStatusIncident(
        db,
        orgId,
        page.id,
        {
          title: String(input.title),
          impact: (input.impact as StatusImpact | undefined) ?? 'major',
          state,
          body: message,
          monitorIds: affects,
          emergencyId: input.emergency ? uuidOf(input.emergency, 'emergency') : null,
        },
        userId,
      )
      return { incident: id, page: pageUrl(page), state }
    },
  },
  {
    name: 'delete_status_incident',
    needs: [
      ['alerts', 'write'],
      ['alerts', 'delete'],
    ],
    title: 'Delete an incident from the status pages',
    description:
      'Removes an incident and its updates from every status page, history included. To end one, post_status_update with state resolved instead. Confirm with the person first.',
    input: z.object({ incident: z.string().describe('The incident id, from list_status_pages.') }),
    deletes: true,
    async run(input, { orgId }) {
      const ok = await deleteStatusIncident(
        services().db,
        orgId,
        uuidOf(input.incident, 'incident'),
      )
      if (!ok) throw new Error('No such incident.')
      return { deleted: input.incident }
    },
  },
  {
    name: 'list_status_subscribers',
    needs: [['monitors', 'read']],
    title: 'List the e-mail subscribers of a status page',
    description:
      'The addresses subscribed to a status page: confirmed or waiting for confirmation, the systems each follows (all, or by their public names) and since when. Subscribers get every incident update and new maintenance window that touches what they follow.',
    input: z.object({ page: z.string().describe('The page id, from list_status_pages.') }),
    async run(input, { orgId }) {
      const page = await pageOf(orgId, input.page)
      const names = new Map(page.components.map((c) => [c.monitor_id, c.name]))
      const subscribers = await listStatusSubscribers(services().db, orgId, page.id)
      return {
        page: page.title,
        emailUpdates: Boolean(page.email_channel_id),
        subscribers: subscribers.map((s) => ({
          id: s.id,
          email: s.email,
          confirmed: Boolean(s.confirmedAt),
          follows: s.monitorIds ? s.monitorIds.flatMap((m) => names.get(m) ?? []) : 'all',
          since: s.createdAt,
        })),
      }
    },
  },
  {
    name: 'delete_status_subscriber',
    needs: [
      ['monitors', 'write'],
      ['monitors', 'delete'],
    ],
    title: 'Remove a status page subscriber',
    description:
      'Removes an address from a status page: it gets no more e-mails. Confirm with the person first.',
    input: z.object({
      page: z.string().describe('The page id, from list_status_pages.'),
      subscriber: z.string().describe('The subscriber id or the e-mail address.'),
    }),
    deletes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const page = await pageOf(orgId, input.page)
      const wanted = String(input.subscriber).trim()
      const subscriber = (await listStatusSubscribers(db, orgId, page.id)).find(
        (s) => s.id === wanted || s.email === normalizeEmail(wanted),
      )
      if (!subscriber) throw new Error('No such subscriber on this page.')
      await deleteStatusSubscriber(db, orgId, page.id, subscriber.id)
      return { deleted: subscriber.email }
    },
  },
  {
    name: 'list_maintenance',
    needs: [['monitors', 'read']],
    title: 'List maintenance windows',
    description:
      'Maintenance windows on now, scheduled, and ended in the last 30 days: when, what they cover (whole products or single monitors) and the note shown on status pages. During a window no emergency opens for what it covers.',
    input: z.object({}),
    async run(_input, { orgId }) {
      const { db } = services()
      const now = new Date()
      const [windows, settings] = await Promise.all([
        listMaintenance(db, orgId, { since: new Date(now.getTime() - 30 * 86_400_000) }),
        getOrganizationSettings(db, orgId),
      ])
      return {
        timeZone: settings.timeZone,
        windows: windows.map((w) => ({
          id: w.id,
          title: w.title,
          note: w.body,
          startsAt: w.startsAt,
          endsAt: w.endsAt,
          state: w.endsAt <= now ? 'ended' : w.startsAt <= now ? 'on' : 'scheduled',
          ...(w.repeat ? { repeats: w.repeat, repeatUntil: w.repeatUntil } : {}),
          ...(w.seriesId ? { occurrenceOf: w.seriesId } : {}),
          covers: w.targets.map((t) =>
            t.monitorId
              ? { product: t.projectName, monitor: t.monitorName, monitorId: t.monitorId }
              : { product: t.projectName, whole: true },
          ),
        })),
      }
    },
  },
  {
    name: 'save_maintenance',
    needs: [['monitors', 'write']],
    title: 'Schedule or change a maintenance window',
    description:
      "Schedules a maintenance window (or changes one by id). During it no emergency opens for what it covers: a whole product holds all of the product's emergencies, a single monitor only its own down emergency. A monitor still down when it ends opens its emergency then. Status pages show it ahead of time with the note, and their e-mail subscribers hear about a new one. `repeat` makes it every day or week at the same time (startsAt and endsAt are the first occurrence). Times: 2026-12-20T02:00 in the organization's time zone, or ISO with an offset.",
    input: z.object({
      id: z.string().optional().describe('The window id, from list_maintenance, to change one.'),
      title: z.string().max(200),
      note: z.string().max(5000).optional().describe('Shown to customers on the status pages.'),
      startsAt: z.string(),
      endsAt: z.string(),
      covers: z
        .array(
          z.object({
            product: z.string().describe('Product slug or name.'),
            monitor: z
              .string()
              .optional()
              .describe('A monitor id or name of that product; leave out for the whole product.'),
          }),
        )
        .min(1),
      repeat: z
        .enum(['none', ...MAINTENANCE_REPEATS] as [string, ...string[]])
        .optional()
        .describe('none (once), daily or weekly. Left out when changing one: it keeps its own.'),
      repeatUntil: z
        .string()
        .optional()
        .describe('The last day an occurrence may start, as 2027-03-31; empty: no end.'),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const { timeZone } = await getOrganizationSettings(db, orgId)
      const id = input.id ? uuidOf(input.id, 'maintenance window') : undefined
      const current = id ? (await listMaintenance(db, orgId)).find((w) => w.id === id) : undefined
      const repeat: MaintenanceRepeat | null =
        input.repeat === undefined
          ? (current?.repeat ?? null)
          : input.repeat === 'none'
            ? null
            : (input.repeat as MaintenanceRepeat)
      const untilText = input.repeatUntil === undefined ? null : String(input.repeatUntil).trim()
      const repeatUntil =
        untilText === null
          ? (current?.repeatUntil ?? null)
          : untilText
            ? timeOf(`${untilText.slice(0, 10)}T23:59`, timeZone, 'repeatUntil')
            : null
      const targets: MaintenanceTarget[] = await Promise.all(
        (input.covers as { product: string; monitor?: string }[]).map(async (c) => {
          const product = await oneProduct(orgId, c.product)
          if (!c.monitor) return { projectId: product.id, monitorId: null }
          const monitor = await monitorOf(orgId, c.monitor, c.product)
          return { projectId: product.id, monitorId: monitor.id }
        }),
      )
      const window = {
        title: String(input.title),
        body: input.note ? String(input.note) : null,
        startsAt: timeOf(String(input.startsAt), timeZone, 'startsAt'),
        endsAt: timeOf(String(input.endsAt), timeZone, 'endsAt'),
        targets,
        repeat,
        repeatUntil,
        timeZone,
      }
      const wrong = checkMaintenance(window)
      if (wrong)
        throw new Error(
          {
            title: 'Give a title of up to 200 characters.',
            body: 'The note takes up to 5,000 characters.',
            times: 'Give both times.',
            order: 'It must end after it starts.',
            length: 'A window lasts at most 31 days; pause the monitor for longer.',
            targets: 'Name at least one product or monitor.',
            repeat: 'repeat is none, daily or weekly.',
            repeatLength: 'A repeating window must be shorter than the time between occurrences.',
            repeatUntil: 'repeatUntil must be after the first occurrence starts.',
          }[wrong] ?? `Check ${wrong}.`,
        )
      const saved = await saveMaintenance(db, orgId, window, userId, id)
      if (!saved) throw new Error('No such maintenance window.')
      await tellLive(orgId, 'monitors')
      return {
        id: saved,
        title: window.title,
        startsAt: window.startsAt,
        endsAt: window.endsAt,
        ...(repeat ? { repeats: repeat, repeatUntil } : {}),
        timeZone,
        manage: `${base()}/settings/maintenance`,
      }
    },
  },
  {
    name: 'end_maintenance',
    needs: [['monitors', 'write']],
    title: 'End a maintenance window now',
    description:
      'Ends a window that is on (emergencies open again from now, and a monitor still down opens its emergency) or calls off one that has not started. On a repeating window it ends or skips only this occurrence; the next one stays.',
    input: z.object({ id: z.string().describe('The window id, from list_maintenance.') }),
    writes: true,
    async run(input, { orgId }) {
      const result = await endMaintenance(
        services().db,
        orgId,
        uuidOf(input.id, 'maintenance window'),
      )
      if (!result) throw new Error('No such maintenance window.')
      await tellLive(orgId, 'monitors')
      return {
        id: input.id,
        result:
          result === 'removed'
            ? 'called off'
            : result === 'skipped'
              ? 'this occurrence skipped; the next one stays'
              : 'ended',
      }
    },
  },
  {
    name: 'delete_maintenance',
    needs: [
      ['monitors', 'write'],
      ['monitors', 'delete'],
    ],
    title: 'Delete a maintenance window',
    description:
      'Removes a window from the list and the status pages; one that is on stops holding emergencies at once. Confirm with the person first.',
    input: z.object({ id: z.string().describe('The window id, from list_maintenance.') }),
    deletes: true,
    async run(input, { orgId }) {
      const ok = await deleteMaintenance(
        services().db,
        orgId,
        uuidOf(input.id, 'maintenance window'),
      )
      if (!ok) throw new Error('No such maintenance window.')
      await tellLive(orgId, 'monitors')
      return { deleted: input.id }
    },
  },
]

/** A change through a tool shows on the public pages at once, like one in the panel. */
export const STATUS_TOOLS: Tool[] = TOOLS.map((tool) =>
  tool.writes || tool.deletes
    ? {
        ...tool,
        run: async (input, ctx) => {
          const result = await tool.run(input, ctx)
          forgetPublicStatus()
          return result
        },
      }
    : tool,
)
