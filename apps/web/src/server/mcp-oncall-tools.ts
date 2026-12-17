import {
  ackMs,
  addOverride,
  deleteOverride,
  deletePolicy,
  deleteSchedule,
  type Hours,
  listGroups,
  MANUAL_DESCRIPTION_MAX,
  MANUAL_TITLE_MAX,
  openManualIncident,
  type ResponseStats,
  resolveMs,
  savePolicy,
  saveSchedule,
} from '@octadash/db'
import { z } from 'zod'
import { overrideSpanOf, policyInputOf, scheduleInputOf } from '@/lib/oncall'
import { isDay, type PeriodChoice, type Preset } from '@/lib/period'
import { services } from './context'
import { loadIncidents } from './incidents'
import { tellLive } from './live'
import { oneProduct, oneProductInput, panelUrl, type Tool } from './mcp-shared'
import { loadOnCall, type OnCall } from './oncall'

/**
 * On call through the tools, the same as Settings › On call: schedules,
 * overrides and escalation policies. People, schedules, channels, products
 * and groups are named by name or id.
 */

function pick<T extends { id: string; name: string }>(
  list: T[],
  wanted: string,
  what: string,
  extra?: (item: T) => string[],
): T {
  const key = wanted.trim().toLowerCase()
  const found = list.find(
    (item) =>
      item.id === wanted ||
      item.name.toLowerCase() === key ||
      (extra?.(item) ?? []).some((x) => x.toLowerCase() === key),
  )
  if (!found) {
    throw new Error(
      `No ${what} "${wanted}". ${what[0]?.toUpperCase()}${what.slice(1)}s: ${list.map((i) => i.name).join(', ') || 'none yet'}.`,
    )
  }
  return found
}

const personOf = (data: OnCall, wanted: string) =>
  pick(data.members, wanted, 'person', (m) => [m.email])

const showSchedule = (s: OnCall['schedules'][number]) => ({
  id: s.id,
  name: s.name,
  timeZone: s.timeZone,
  shiftDays: s.shiftDays,
  startsOn: s.startsOn,
  handoffTime: s.handoffTime,
  hours: s.hours ? showHours(s.hours) : 'every hour',
  rotation: s.members.map((m) => (m.left ? `${m.name} (left, skipped)` : m.name)),
  layers: s.layers.map((l) => ({
    name: l.name,
    timeZone: l.timeZone,
    shiftDays: l.shiftDays,
    startsOn: l.startsOn,
    handoffTime: l.handoffTime,
    hours: l.hours ? showHours(l.hours) : 'every hour',
    rotation: l.members.map((m) => (m.left ? `${m.name} (left, skipped)` : m.name)),
  })),
  onCallNow: s.now
    ? { person: s.now.name, until: s.now.to.toISOString(), covering: s.now.override }
    : null,
  ...(s.nobody ? { nobodyNow: s.nobody } : {}),
  next: s.upcoming.slice(0, 6).map((shift) => ({
    person: shift.name,
    from: shift.from.toISOString(),
    to: shift.to.toISOString(),
    covering: shift.override,
  })),
  overrides: s.overrides.map((o) => ({
    id: o.id,
    person: o.name,
    from: o.startsAt.toISOString(),
    to: o.endsAt.toISOString(),
    note: o.note,
  })),
})

const DAY_NAMES = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const

const showHours = (h: Hours) => ({
  days: h.days.map((d) => DAY_NAMES[d - 1]),
  from: h.from,
  to: h.to,
})

const hoursInput = z
  .object({
    days: z
      .array(z.enum(DAY_NAMES))
      .min(1)
      .describe('Days of the week the window starts on: mon, tue, wed, thu, fri, sat, sun.'),
    from: z.string().describe('"HH:MM" in the layer\'s time zone.'),
    to: z
      .string()
      .describe(
        '"HH:MM". Before or equal to from, the window runs past midnight; "00:00" to "00:00" is the whole day.',
      ),
  })
  .nullable()
  .optional()
  .describe('Only these hours; leave out or null for every hour.')

const hoursOfInput = (h: z.infer<typeof hoursInput>) =>
  h ? { days: h.days.map((d) => DAY_NAMES.indexOf(d) + 1), from: h.from, to: h.to } : null

const showPolicy = (p: OnCall['policies'][number]) => ({
  id: p.id,
  name: p.name,
  enabled: p.enabled,
  covers:
    p.covers.products.length + p.covers.groups.length === 0
      ? 'every product'
      : { products: p.covers.products, groups: p.covers.groups },
  steps: p.steps.map((step, i) => ({
    call: (p.stepNames[i] ?? []).map((t) =>
      t.kind === 'oncall'
        ? { onCallIn: t.name }
        : t.kind === 'person'
          ? { person: t.name }
          : { channel: t.name },
    ),
    thenWaitMinutes: step.minutes,
  })),
  repeat: p.repeat,
})

const target = z
  .object({
    on_call: z.string().optional().describe('A schedule (name or id): whoever is on call in it.'),
    person: z.string().optional().describe('A member: name, email or id.'),
    channel: z.string().optional().describe('An alert channel: name or id, from list_channels.'),
  })
  .describe('Exactly one of on_call, person or channel.')

interface LayerInput {
  name: string
  people: string[]
  time_zone: string
  shift_days: number
  starts_on: string
  handoff_time: string
  hours?: z.infer<typeof hoursInput>
}

export const ONCALL_TOOLS: Tool[] = [
  {
    name: 'on_call',
    needs: [['alerts', 'read']],
    title: 'Who is on call, schedules and escalation policies',
    description:
      'Each on-call schedule with its rotation, who is on call now and until when, the next turns and overrides (times in UTC, ISO), and each escalation policy: what it covers and who each step calls, and how long it waits for someone to take the emergency before the next step.',
    input: z.object({}),
    async run(_input, { orgId }) {
      const data = await loadOnCall(orgId)
      return {
        schedules: data.schedules.map(showSchedule),
        policies: data.policies.map(showPolicy),
        ...(data.policies.length > 0 && !data.hasEmailChannel
          ? {
              warning:
                'People are called by email through an email channel, and the organization has none: add one in panel_page channels.',
            }
          : {}),
      }
    },
  },
  {
    name: 'save_schedule',
    needs: [['alerts', 'write']],
    title: 'Create or change an on-call schedule',
    description:
      'People take turns, in the order given, each for shift_days, handing over at handoff_time in time_zone; the first turn starts on starts_on. hours limits that rotation to some days and hours. layers puts more rotations over it, each with its own people, turns, time zone and hours: where a later layer covers the moment (its hours, its first turn started) it wins. Business hours over nights; or follow the sun, one layer per region in its own office hours. Outside every layer nobody is on call and the policy step is skipped. Give schedule to change one (every field is then replaced, layers included).',
    input: z.object({
      schedule: z.string().optional().describe('To change one: its name or id, from on_call.'),
      name: z.string().max(80),
      people: z.array(z.string()).min(1).describe('Members in turn order: name, email or id.'),
      time_zone: z.string().describe('IANA time zone, such as America/Sao_Paulo.'),
      shift_days: z.number().int().min(1).max(28).describe('1 daily, 7 weekly.'),
      starts_on: z.string().describe('The first turn\'s day, "YYYY-MM-DD".'),
      handoff_time: z.string().default('09:00').describe('Local time of each handover, "HH:MM".'),
      hours: hoursInput,
      layers: z
        .array(
          z.object({
            name: z.string().max(40),
            people: z.array(z.string()).min(1).describe('Name, email or id, in turn order.'),
            time_zone: z.string(),
            shift_days: z.number().int().min(1).max(28),
            starts_on: z.string(),
            handoff_time: z.string().default('09:00'),
            hours: hoursInput,
          }),
        )
        .max(5)
        .optional()
        .describe('Rotations over this one, lowest first. Leave out for none.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const data = await loadOnCall(orgId)
      const existing = input.schedule
        ? pick(data.schedules, String(input.schedule), 'schedule')
        : null
      const people = (input.people as string[]).map((p) => personOf(data, p).id)
      const checked = scheduleInputOf(
        {
          name: input.name,
          timeZone: input.time_zone,
          members: people,
          shiftDays: input.shift_days,
          startsOn: input.starts_on,
          handoffTime: input.handoff_time,
          hours: hoursOfInput(input.hours as z.infer<typeof hoursInput>),
          layers: ((input.layers ?? []) as LayerInput[]).map((l) => ({
            name: l.name,
            members: l.people.map((p) => personOf(data, p).id),
            timeZone: l.time_zone,
            shiftDays: l.shift_days,
            startsOn: l.starts_on,
            handoffTime: l.handoff_time,
            hours: hoursOfInput(l.hours),
          })),
        },
        new Set(data.members.map((m) => m.id)),
      )
      if ('error' in checked) {
        throw new Error(
          `Not saved: ${checked.error}${checked.layer ? ` in layer ${checked.layer}` : ''}.`,
        )
      }
      const id = await saveSchedule(services().db, orgId, existing?.id ?? null, checked.value)
      if (!id) throw new Error('That schedule no longer exists.')
      const saved = (await loadOnCall(orgId)).schedules.find((s) => s.id === id)
      return saved ? showSchedule(saved) : { id }
    },
  },
  {
    name: 'delete_schedule',
    needs: [
      ['alerts', 'write'],
      ['alerts', 'delete'],
    ],
    title: 'Delete an on-call schedule',
    description:
      'Deletes a schedule and its overrides; policy steps that called whoever is on call in it stop calling anyone from it. Confirm with the person first.',
    input: z.object({ schedule: z.string().describe('Name or id, from on_call.') }),
    deletes: true,
    async run(input, { orgId }) {
      const found = pick((await loadOnCall(orgId)).schedules, String(input.schedule), 'schedule')
      await deleteSchedule(services().db, orgId, found.id)
      return { deleted: found.name }
    },
  },
  {
    name: 'add_override',
    needs: [['alerts', 'write']],
    title: 'Someone covers part of a schedule',
    description:
      'Puts a person on call in a schedule from one moment to another (a holiday, a swap), instead of whoever\'s turn it is. Times as ISO with an offset ("2026-12-24T18:00:00-03:00"), or local "YYYY-MM-DDTHH:MM" in the schedule\'s time zone. At most 92 days.',
    input: z.object({
      schedule: z.string().describe('Name or id, from on_call.'),
      person: z.string().describe('Who covers: name, email or id.'),
      from: z.string(),
      to: z.string(),
      note: z.string().max(200).optional(),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const data = await loadOnCall(orgId)
      const schedule = pick(data.schedules, String(input.schedule), 'schedule')
      const person = personOf(data, String(input.person))
      const parse = (value: unknown) =>
        /[zZ]|[+-]\d{2}:?\d{2}$/.test(String(value)) ? new Date(String(value)) : value
      const span = overrideSpanOf(parse(input.from), parse(input.to), schedule.timeZone)
      if (
        'error' in span ||
        Number.isNaN(+span.value.startsAt) ||
        Number.isNaN(+span.value.endsAt)
      ) {
        throw new Error(
          `Not added: ${'error' in span ? span.error : 'when'} (from and to, ISO with an offset or local in ${schedule.timeZone}).`,
        )
      }
      const id = await addOverride(services().db, orgId, {
        scheduleId: schedule.id,
        userId: person.id,
        ...span.value,
        note: input.note ? String(input.note).trim() || null : null,
        createdBy: userId,
      })
      return {
        override: id,
        schedule: schedule.name,
        person: person.name,
        from: span.value.startsAt.toISOString(),
        to: span.value.endsAt.toISOString(),
      }
    },
  },
  {
    name: 'delete_override',
    needs: [
      ['alerts', 'write'],
      ['alerts', 'delete'],
    ],
    title: 'Remove an override',
    description: 'The turn goes back to whoever it belongs to. Override ids come from on_call.',
    input: z.object({ override: z.string() }),
    deletes: true,
    async run(input, { orgId }) {
      const removed = await deleteOverride(services().db, orgId, String(input.override))
      if (!removed) throw new Error('No such override: see on_call.')
      return { removed: true }
    },
  },
  {
    name: 'save_escalation_policy',
    needs: [['alerts', 'write']],
    title: 'Create or change an escalation policy',
    description:
      "When an emergency opens and its message goes out, its product's policy calls people step by step until someone takes it (\"I'm on it\", take_emergencies). Each step calls whoever is on call in schedules, chosen people (by email, through the organization's email channel) and channels, then waits wait_minutes before the next; after the last step and its wait, the list runs again repeat times. Covers products and groups, or every product when both are left out; a product uses the policy that names it, else one of its groups, else the one for every product. Signals never call anyone. Give policy to change one (every field is replaced).",
    input: z.object({
      policy: z.string().optional().describe('To change one: its name or id, from on_call.'),
      name: z.string().max(80),
      products: z.array(z.string()).optional().describe('Product slugs or names.'),
      groups: z.array(z.string()).optional().describe('Group names or slugs.'),
      steps: z
        .array(
          z.object({
            call: z.array(target).min(1),
            wait_minutes: z.number().int().min(1).max(1440),
          }),
        )
        .min(1)
        .max(10),
      repeat: z.number().int().min(0).max(9).default(1),
      enabled: z.boolean().default(true),
    }),
    writes: true,
    async run(input, { orgId }) {
      const data = await loadOnCall(orgId)
      const existing = input.policy ? pick(data.policies, String(input.policy), 'policy') : null
      const products = ((input.products as string[] | undefined) ?? []).map(
        (p) => pick(data.products, p, 'product', (x) => [x.slug]).id,
      )
      const groups = ((input.groups as string[] | undefined) ?? []).map(
        (g) => pick(data.groups, g, 'group', (x) => [x.slug]).id,
      )
      type Call = { on_call?: string; person?: string; channel?: string }
      const steps = (input.steps as { call: Call[]; wait_minutes: number }[]).map((step) => ({
        minutes: step.wait_minutes,
        targets: step.call.map((c) => {
          if ([c.on_call, c.person, c.channel].filter(Boolean).length !== 1) {
            throw new Error('Each call names exactly one of on_call, person or channel.')
          }
          if (c.on_call)
            return { kind: 'oncall' as const, id: pick(data.schedules, c.on_call, 'schedule').id }
          if (c.person) return { kind: 'person' as const, id: personOf(data, c.person).id }
          return {
            kind: 'channel' as const,
            id: pick(data.channels, c.channel ?? '', 'channel').id,
          }
        }),
      }))
      const checked = policyInputOf(
        {
          name: input.name,
          projectIds: products,
          groupIds: groups,
          steps,
          repeat: input.repeat,
          enabled: input.enabled,
        },
        {
          schedules: new Set(data.schedules.map((s) => s.id)),
          people: new Set(data.members.map((m) => m.id)),
          channels: new Set(data.channels.map((c) => c.id)),
        },
      )
      if ('error' in checked) throw new Error(`Not saved: ${checked.error}.`)
      const id = await savePolicy(services().db, orgId, existing?.id ?? null, checked.value)
      if (!id) throw new Error('That policy no longer exists.')
      const after = await loadOnCall(orgId)
      const saved = after.policies.find((p) => p.id === id)
      return {
        ...(saved ? showPolicy(saved) : { id }),
        ...(!after.hasEmailChannel && steps.some((s) => s.targets.some((t) => t.kind !== 'channel'))
          ? {
              warning:
                'People are called by email and there is no email channel: panel_page channels.',
            }
          : {}),
      }
    },
  },
  {
    name: 'delete_escalation_policy',
    needs: [
      ['alerts', 'write'],
      ['alerts', 'delete'],
    ],
    title: 'Delete an escalation policy',
    description:
      'Emergencies it is escalating stop escalating; their channels still get the messages of their rules. Confirm with the person first.',
    input: z.object({ policy: z.string().describe('Name or id, from on_call.') }),
    deletes: true,
    async run(input, { orgId }) {
      const found = pick((await loadOnCall(orgId)).policies, String(input.policy), 'policy')
      await deletePolicy(services().db, orgId, found.id)
      await tellLive(orgId, 'incidents')
      return { deleted: found.name }
    },
  },
  {
    name: 'open_incident',
    needs: [['alerts', 'write']],
    title: 'Open an incident by hand',
    description:
      "Opens an incident on one product for something no check sees (a customer reported a problem, a partner is down), as the person who approved this app. An emergency is on everyone's strip, told on every channel at once and escalated by the on-call policy until someone takes it; a signal is only recorded. With take (default true) the person takes it now and nobody is paged. It only ends when someone closes it (close_emergency). Returns its id and page.",
    input: z.object({
      product: oneProductInput,
      title: z.string().trim().min(1).max(MANUAL_TITLE_MAX).describe('Short, like a headline.'),
      description: z
        .string()
        .trim()
        .max(MANUAL_DESCRIPTION_MAX)
        .default('')
        .describe('What is known so far; it goes in the message.'),
      level: z.enum(['emergency', 'signal']).default('emergency'),
      take: z.boolean().default(true),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const project = await oneProduct(orgId, String(input.product))
      const { db, env } = services()
      const person = await db
        .selectFrom('auth_user')
        .select('name')
        .where('id', '=', userId)
        .executeTakeFirst()
      const opened = await openManualIncident(db, {
        orgId,
        projectId: project.id,
        userId,
        userName: person?.name ?? '?',
        title: String(input.title),
        description: String(input.description ?? ''),
        level: input.level === 'signal' ? 'signal' : 'emergency',
        take: input.take !== false,
        at: new Date(),
      })
      if (!opened) throw new Error('The product is gone.')
      await tellLive(orgId, 'incidents')
      return {
        id: opened.id,
        level: opened.level,
        takenByYou: input.take !== false,
        page: `${panelUrl(env.OCTADASH_URL)}/p/${project.slug}/emergencies/${opened.id}`,
      }
    },
  },
  {
    name: 'incidents',
    needs: [['alerts', 'read']],
    title: 'Incidents, MTTA and MTTR',
    description:
      'Every emergency and signal that started in a period (default the last 30 days), opened by a check or by a person, with MTTA (mean time from when people were told to the first "I\'m on it") and MTTR (mean time from start to end), overall and by product, group, the person who took it first and severity, plus the latest incidents. Incidents grouped under another (one product down because its server is) and new-issue notices stay out. Times are in seconds.',
    input: z.object({
      product: z.string().optional().describe('Product slug or name. Leave out for every product.'),
      group: z.string().optional().describe('Or a group slug or name.'),
      period: z
        .enum(['today', '24h', '7d', '30d'])
        .default('30d')
        .describe('today, 24h, 7d or 30d (default). from and to choose days instead.'),
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('First day of a range, YYYY-MM-DD, with to.'),
      to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('Last day of a range, YYYY-MM-DD, included.'),
    }),
    async run(input, { orgId }) {
      const { db, env } = services()
      let projectIds: string[] | null = null
      if (input.product) {
        projectIds = [(await oneProduct(orgId, String(input.product))).id]
      } else if (input.group) {
        const groups = await listGroups(db, orgId)
        projectIds = pick(groups, String(input.group), 'group', (g) => [g.slug]).project_ids
      }
      const from = typeof input.from === 'string' ? input.from : undefined
      const to = typeof input.to === 'string' ? input.to : undefined
      const choice: PeriodChoice =
        isDay(from) && isDay(to)
          ? { id: 'custom', from: from <= to ? from : to, to: from <= to ? to : from }
          : { id: (input.period as Preset | undefined) ?? '30d' }
      const data = await loadIncidents(orgId, projectIds, choice)
      const sec = (ms: number | null) => (ms === null ? null : Math.round(ms / 1000))
      const stats = (s: ResponseStats) => ({
        count: s.count,
        taken: s.taken,
        resolved: s.resolved,
        open: s.open,
        mttaSeconds: sec(s.mttaMs),
        mttrSeconds: sec(s.mttrMs),
      })
      const panel = panelUrl(env.OCTADASH_URL)
      return {
        period: { from: data.period.from.toISOString(), to: data.period.to.toISOString() },
        ...stats(data.totals),
        byProduct: data.byProduct.map((s) => ({ product: s.name, ...stats(s.stats) })),
        byGroup: data.byGroup.map((s) => ({ group: s.name, ...stats(s.stats) })),
        byPerson: data.byPerson.map((s) => ({
          person: s.key === null ? null : s.name || 'someone who left',
          ...stats(s.stats),
        })),
        bySeverity: data.byLevel.map((s) => ({ severity: s.key, ...stats(s.stats) })),
        latest: data.rows.slice(0, 20).map((r) => {
          const product = data.names.products.get(r.project_id)
          return {
            id: r.id,
            product: product?.slug ?? r.project_id,
            kind: r.kind,
            severity: r.level,
            name: (r.data as { name?: unknown } | null)?.name ?? null,
            startedAt: r.started_at.toISOString(),
            endedAt: r.resolved_at?.toISOString() ?? null,
            tookIt: r.took_by ? (data.names.people.get(r.took_by) ?? 'someone who left') : null,
            ackSeconds: sec(ackMs(r)),
            lastedSeconds: sec(resolveMs(r)),
            postmortem: r.postmortem,
            page: product ? `${panel}/p/${product.slug}/emergencies/${r.id}` : null,
          }
        }),
      }
    },
  },
]
