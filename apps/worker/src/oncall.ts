import type { Logger } from '@octadash/core'
import {
  addIncidentEvents,
  type ChannelRow,
  claimDueEscalations,
  coversOf,
  type Db,
  type DueEscalation,
  listEnabledChannels,
  listOverrides,
  listPolicies,
  listSchedules,
  nextStep,
  type Override,
  onCallAt,
  type Policy,
  peopleOf,
  personTargets,
  providersDownNow,
  type Schedule,
  setEscalation,
} from '@octadash/db'
import {
  type AlertMessage,
  emailSubject,
  emailText,
  isEmailIntegration,
  type NotificationIntegration,
  reachPeople,
  sendDirectEmail,
} from '@octadash/integrations'
import { alertLocale, pageMessage, takeLine } from './alert-text'

/**
 * Escalation: when an emergency opens and nobody takes it, its policy calls
 * people and channels step by step. Each pass sends what is due, one message
 * per person and per channel however many emergencies they are called for,
 * and writes who was called on each emergency's timeline.
 */

export interface Person {
  id: string
  name: string
  email: string
}

export interface Reach {
  ok: boolean
  /** How the person was told: "email". */
  via: string | null
  error: string | null
}

/**
 * Tells one person. Today: their account email, through the organization's
 * first email channel (the way invitations go). Per-person routes (their own
 * Telegram, ntfy...) plug in here.
 */
export async function reachPerson(
  person: Person,
  message: AlertMessage,
  emailChannel: { integration: string; config: Record<string, unknown> } | null,
  ctx: { fetch: typeof fetch; signal: AbortSignal },
): Promise<Reach> {
  if (!emailChannel || !isEmailIntegration(emailChannel.integration)) {
    return { ok: false, via: null, error: 'no-email-channel' }
  }
  try {
    await sendDirectEmail(
      emailChannel.integration,
      emailChannel.config,
      { to: person.email, subject: emailSubject(message), text: emailText(message) },
      ctx,
    )
    return { ok: true, via: 'email', error: null }
  } catch (err) {
    return { ok: false, via: 'email', error: err instanceof Error ? err.message : String(err) }
  }
}

/** Who a step calls, resolved at that moment. */
export type Recipient =
  | { kind: 'person'; id: string; name: string; email: string; schedule: string | null }
  | { kind: 'channel'; id: string; name: string; channel: ChannelRow }

/** One line of a `paged` event: who was called and whether it went out. */
export interface PagedTo {
  kind: 'person' | 'channel'
  id: string
  name: string
  /** The schedule that made them on call, when it was a turn. */
  schedule: string | null
  via: string | null
  ok: boolean
  error: string | null
}

export interface PagedBody {
  step: number
  round: number
  to: PagedTo[]
}

/**
 * Who one step calls for an incident: whoever is on call in each schedule it
 * names, the people it names (still in the organization) and its channels
 * (still on). The same person or channel once.
 */
export function recipientsOf(
  incident: { org_id: string },
  policy: Policy,
  step: number,
  context: {
    at: Date
    schedules: Schedule[]
    overrides: Override[]
    people: Map<string, { name: string; email: string; orgIds: string[] }>
    channels: ChannelRow[]
  },
): Recipient[] {
  const current = policy.steps[step]
  if (!current) return []
  const found = new Map<string, Recipient>()
  const person = (id: string, schedule: string | null) => {
    const who = context.people.get(id)
    if (!who?.orgIds.includes(incident.org_id) || found.has(`person:${id}`)) return
    found.set(`person:${id}`, { kind: 'person', id, name: who.name, email: who.email, schedule })
  }
  for (const target of current.targets) {
    if (target.kind === 'oncall') {
      const schedule = context.schedules.find((s) => s.id === target.id)
      if (!schedule) continue
      const shift = onCallAt(schedule, coversOf(context.overrides, schedule.id), context.at)
      if (shift) person(shift.userId, schedule.name)
    } else if (target.kind === 'person') {
      person(target.id, null)
    } else {
      const channel = context.channels.find(
        (c) => c.id === target.id && c.org_id === incident.org_id,
      )
      if (channel && !found.has(`channel:${channel.id}`)) {
        found.set(`channel:${channel.id}`, {
          kind: 'channel',
          id: channel.id,
          name: channel.name,
          channel,
        })
      }
    }
  }
  return [...found.values()]
}

export interface EscalationDeps {
  db: Db
  log: Logger
  panelUrl: string
  fetch: typeof fetch
  now: () => Date
  notifiers: Map<string, NotificationIntegration>
  /** The channel's settings with its secrets decrypted. */
  configOf: (channel: ChannelRow) => Record<string, unknown>
  sendTimeoutMs: number
  /** The install's secret, which signs the "I'm on it" link in each person's e-mail. */
  secret: string
}

/**
 * Runs every escalation step that is due. Returns the organizations whose
 * emergencies changed, for live screens.
 */
export async function escalate(deps: EscalationDeps): Promise<Set<string>> {
  const at = deps.now()
  const changed = new Set<string>()
  await deps.db.transaction().execute(async (trx) => {
    const due = await claimDueEscalations(trx, at)
    if (due.length === 0) return
    const orgIds = [...new Set(due.map((i) => i.org_id))]
    const [people, channels, perOrg] = await Promise.all([
      peopleOf(trx, orgIds),
      listEnabledChannels(trx, orgIds),
      Promise.all(
        orgIds.map(async (orgId) => {
          const [policies, schedules, overrides] = await Promise.all([
            listPolicies(trx, orgId),
            listSchedules(trx, orgId),
            listOverrides(trx, orgId, at),
          ])
          return [orgId, { policies, schedules, overrides }] as const
        }),
      ),
    ])
    const orgs = new Map(perOrg)

    // Who gets what: one message per person or channel, listing their emergencies.
    const batches = new Map<
      string,
      { recipient: Recipient; incidents: DueEscalation[]; waitedMs: number | null }
    >()
    const calls = new Map<string, { incident: DueEscalation; step: number; keys: string[] }>()
    for (const incident of due) {
      changed.add(incident.org_id)
      const org = orgs.get(incident.org_id)
      const policy = org?.policies.find((p) => p.id === incident.escalation_policy_id)
      const step = incident.escalation_step ?? 0
      if (!org || !policy) {
        await setEscalation(trx, incident.id, null)
        continue
      }
      if (step >= policy.steps.length) {
        // The last wait is over and nobody took it.
        await addIncidentEvents(
          trx,
          incident.org_id,
          [incident.id],
          null,
          'escalated',
          JSON.stringify({ rounds: incident.escalation_round + 1, policy: policy.name }),
          at,
        )
        await setEscalation(trx, incident.id, null)
        continue
      }
      const recipients = recipientsOf(incident, policy, step, {
        at,
        schedules: org.schedules,
        overrides: org.overrides,
        people,
        channels,
      })
      const waitedMs =
        step > 0 || incident.escalation_round > 0
          ? at.getTime() - (incident.notified_open_at ?? incident.started_at).getTime()
          : null
      const keys: string[] = []
      for (const recipient of recipients) {
        const key = `${recipient.kind}:${recipient.id}`
        keys.push(key)
        const batch = batches.get(key) ?? { recipient, incidents: [], waitedMs }
        batch.incidents.push(incident)
        batch.waitedMs = Math.max(batch.waitedMs ?? 0, waitedMs ?? 0) || null
        batches.set(key, batch)
      }
      calls.set(incident.id, { incident, step, keys })
      await setEscalation(trx, incident.id, nextStep(policy, step, incident.escalation_round, at))
    }

    // An email channel per organization, to reach people.
    const emailOf = new Map<string, { integration: string; config: Record<string, unknown> }>()
    for (const channel of channels) {
      if (!emailOf.has(channel.org_id) && isEmailIntegration(channel.integration)) {
        try {
          emailOf.set(channel.org_id, {
            integration: channel.integration,
            config: deps.configOf(channel),
          })
        } catch (err) {
          deps.log.warn({ channel: channel.id, err }, 'email channel unreadable')
        }
      }
    }

    /**
     * Calls one person where they chose for on-call calls in Notifications
     * (their e-mail, their own channels). With every destination turned off,
     * the call still goes to their e-mail: being on call means being reached.
     */
    const pagePerson = async (
      orgId: string,
      person: Person,
      message: AlertMessage,
      email: { integration: string; config: Record<string, unknown> } | null,
      ctx: { fetch: typeof fetch; signal: AbortSignal },
    ): Promise<Reach> => {
      const [target] = await personTargets(deps.db, [orgId], 'page', [person.id])
      if (!target || (!target.email && target.channels.length === 0)) {
        return reachPerson(person, message, email, ctx)
      }
      const tries = await reachPeople(
        [
          {
            userId: person.id,
            email: target.email,
            channels: target.channels.map((c) => ({
              id: c.id,
              integration: c.integration,
              config: deps.configOf(c),
            })),
          },
        ],
        message,
        {
          emailChannel: email ? { id: '', ...email } : null,
          fetch: ctx.fetch,
          timeoutMs: deps.sendTimeoutMs,
        },
      )
      const via = tries
        .map((t) =>
          t.channelId === null
            ? 'email'
            : (target.channels.find((c) => c.id === t.channelId)?.integration ?? 'channel'),
        )
        .join(', ')
      const ok = tries.some((t) => t.ok)
      const error = tries
        .filter((t) => !t.ok)
        .map((t) => t.error)
        .join('; ')
      return { ok, via: via || null, error: error || null }
    }

    const results = new Map<string, Reach>()
    await Promise.all(
      [...batches.entries()].map(async ([key, { recipient, incidents, waitedMs }]) => {
        const orgId = incidents[0]?.org_id ?? ''
        const ctx = { fetch: deps.fetch, signal: AbortSignal.timeout(deps.sendTimeoutMs) }
        const providersDown = await providersDownNow(deps.db, [
          ...new Set(incidents.map((incident) => incident.project_id)),
        ]).catch(() => undefined)
        try {
          if (recipient.kind === 'person') {
            const email = emailOf.get(orgId) ?? null
            const locale = alertLocale(
              channels.find((c) => c.org_id === orgId && isEmailIntegration(c.integration))
                ?.locale ?? 'en',
            )
            const message = pageMessage(incidents, {
              now: at,
              locale,
              panelUrl: deps.panelUrl,
              waitedMs,
              providersDown,
            })
            message.take = takeLine(locale, {
              panelUrl: deps.panelUrl,
              secret: deps.secret,
              orgId,
              userId: recipient.id,
              incidentIds: incidents.map((incident) => incident.id),
              at,
            })
            results.set(key, await pagePerson(orgId, recipient, message, email, ctx))
          } else {
            const integration = deps.notifiers.get(recipient.channel.integration)
            if (!integration)
              throw new Error(`unknown integration ${recipient.channel.integration}`)
            const config = integration.config.parse(deps.configOf(recipient.channel))
            const message = pageMessage(incidents, {
              now: at,
              locale: alertLocale(recipient.channel.locale),
              panelUrl: deps.panelUrl,
              waitedMs,
              providersDown,
            })
            await integration.send(message, config, ctx)
            results.set(key, { ok: true, via: recipient.channel.integration, error: null })
          }
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err)
          deps.log.warn({ to: key, error }, 'escalation call not delivered')
          results.set(key, { ok: false, via: null, error })
        }
      }),
    )

    for (const { incident, step, keys } of calls.values()) {
      const body: PagedBody = {
        step,
        round: incident.escalation_round,
        to: keys.flatMap((key) => {
          const recipient = batches.get(key)?.recipient
          const result = results.get(key)
          if (!recipient || !result) return []
          return [
            {
              kind: recipient.kind,
              id: recipient.id,
              name: recipient.name,
              schedule: recipient.kind === 'person' ? recipient.schedule : null,
              via: result.via,
              ok: result.ok,
              error: result.error,
            },
          ]
        }),
      }
      await addIncidentEvents(
        trx,
        incident.org_id,
        [incident.id],
        null,
        'paged',
        JSON.stringify(body),
        at,
      )
    }
  })
  return changed
}
