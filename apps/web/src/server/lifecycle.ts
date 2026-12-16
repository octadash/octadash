import {
  type Activation,
  activationRates,
  DEFAULT_INACTIVE_DAYS,
  keyEventAdoption,
  type Lifecycle,
  lifecycle,
  listKeyEvents,
  listSignupEvents,
  type PersonSummary,
  peopleByHash,
  type Stickiness,
  stickiness,
} from '@octadash/db'
import { services } from './context'

const DAY = 86_400_000

/** What a product's activation and lifecycle look like, as the page and the MCP tool show it. */
export interface LifecycleData {
  days: number
  activationEvent: string | null
  inactiveDays: number
  /** People who signed up in the period, and who did the activation event within 7 days. */
  activation: Activation | null
  /** Active people (by the app's id) and how many did each key event. */
  active: number
  adoption: { event: string; people: number; percent: number }[]
  lifecycle: Lifecycle
  /** Average people per day and per week, and people in the whole period. */
  stickiness: Stickiness
  /** With person profiles on: who went inactive and who came back. */
  inactivePeople: PersonSummary[]
  reactivatedPeople: PersonSummary[]
}

/** Activation, key event adoption, inactive and reactivated people of one product over `days`. */
export async function loadLifecycle(
  orgId: string,
  project: {
    id: string
    activation_event: string | null
    inactive_days: number | null
    person_profiles: boolean
  },
  days = 30,
  now = new Date(),
): Promise<LifecycleData> {
  const { db, clickhouse } = services()
  const inactiveDays = project.inactive_days ?? DEFAULT_INACTIVE_DAYS
  const scope = {
    orgId,
    projectIds: [project.id],
    from: new Date(now.getTime() - days * DAY),
    to: now,
  }
  const [keys, signups] = await Promise.all([
    listKeyEvents(db, orgId, [project.id]),
    listSignupEvents(db, orgId, [project.id]),
  ])
  const activationRefs = project.activation_event
    ? [{ projectId: project.id, event: project.activation_event }]
    : []
  const [rates, adoption, moves, sticky] = await Promise.all([
    // Sign-ups need the 7 days after them to have had a chance to activate.
    activationRates(
      clickhouse,
      { ...scope, to: new Date(now.getTime() - 7 * DAY) },
      signups,
      activationRefs,
    ),
    keyEventAdoption(
      clickhouse,
      scope,
      keys.map((k) => ({ projectId: k.projectId, event: k.event })),
    ),
    lifecycle(
      clickhouse,
      { orgId, projectId: project.id, from: scope.from, to: now },
      inactiveDays,
    ),
    stickiness(clickhouse, scope),
  ])
  const active = adoption.active.get(project.id) ?? 0
  const [inactivePeople, reactivatedPeople] = project.person_profiles
    ? await Promise.all([
        peopleByHash(clickhouse, orgId, project.id, moves.inactivePeople),
        peopleByHash(clickhouse, orgId, project.id, moves.reactivatedPeople),
      ])
    : [[], []]
  return {
    days,
    activationEvent: project.activation_event,
    inactiveDays,
    activation: rates[0] ?? null,
    active,
    adoption: keys.map((k) => {
      const people = adoption.events.find((e) => e.event === k.event)?.people ?? 0
      return { event: k.event, people, percent: active ? Math.round((people / active) * 100) : 0 }
    }),
    lifecycle: moves,
    stickiness: sticky,
    inactivePeople,
    reactivatedPeople,
  }
}
