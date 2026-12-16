import {
  addOverride,
  deleteOverride,
  deletePolicy,
  deleteSchedule,
  savePolicy,
  saveSchedule,
} from '@octadash/db'
import { z } from 'zod'
import { overrideSpanOf, policyInputOf, scheduleInputOf } from '@/lib/oncall'
import { services } from './context'
import { tellLive } from './live'
import type { Tool } from './mcp-shared'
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
  rotation: s.members.map((m) => (m.left ? `${m.name} (left, skipped)` : m.name)),
  onCallNow: s.now
    ? { person: s.now.name, until: s.now.to.toISOString(), covering: s.now.override }
    : null,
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
      'People take turns, in the order given, each for shift_days, handing over at handoff_time in time_zone; the first turn starts on starts_on. Give schedule to change one (every field is then replaced).',
    input: z.object({
      schedule: z.string().optional().describe('To change one: its name or id, from on_call.'),
      name: z.string().max(80),
      people: z.array(z.string()).min(1).describe('Members in turn order: name, email or id.'),
      time_zone: z.string().describe('IANA time zone, such as America/Sao_Paulo.'),
      shift_days: z.number().int().min(1).max(28).describe('1 daily, 7 weekly.'),
      starts_on: z.string().describe('The first turn\'s day, "YYYY-MM-DD".'),
      handoff_time: z.string().default('09:00').describe('Local time of each handover, "HH:MM".'),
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
        },
        new Set(data.members.map((m) => m.id)),
      )
      if ('error' in checked) throw new Error(`Not saved: ${checked.error}.`)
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
]
