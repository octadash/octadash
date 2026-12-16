import {
  type Hours,
  isTimeZone,
  type Layer,
  MAX_LAYERS,
  MAX_REPEAT,
  MAX_STEPS,
  type PolicyInput,
  parseEscalationSteps,
  type ScheduleInput,
  STEP_MINUTES,
  zonedInstant,
} from '@octadash/db'

/**
 * What the panel and the tools both check before saving on-call settings, so
 * a schedule or policy made either way is the same. Errors are keys under
 * `onCall.errors`.
 */

export type Checked<T> = { value: T } | { error: string }

const DAY = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const LOCAL = /^(\d{4}-\d{2}-\d{2})T(([01]\d|2[0-3]):[0-5]\d)/

export const SHIFT_CHOICES = [1, 7, 14] as const
export const MAX_MEMBERS = 50

interface RotationRaw {
  timeZone?: unknown
  members?: unknown
  shiftDays?: unknown
  startsOn?: unknown
  handoffTime?: unknown
  hours?: unknown
}

/** Hours from the form or the tools: days 1 (Monday) to 7, from and to "HH:MM". Null: always. */
function hoursOf(raw: unknown): Checked<Hours | null> {
  if (raw === null || raw === undefined || raw === '') return { value: null }
  if (typeof raw !== 'object') return { error: 'hours' }
  const value = raw as { days?: unknown; from?: unknown; to?: unknown }
  const days = Array.isArray(value.days) ? [...new Set(value.days.map(Number))] : []
  if (days.length === 0 || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
    return { error: 'hoursDays' }
  }
  const from = String(value.from ?? '')
  const to = String(value.to ?? '')
  if (!TIME.test(from) || !TIME.test(to)) return { error: 'hours' }
  return { value: { days: days.sort((a, b) => a - b), from, to } }
}

function rotationOf(raw: RotationRaw, orgMembers: Set<string>): Checked<Omit<Layer, 'name'>> {
  const timeZone = String(raw.timeZone ?? '')
  if (!isTimeZone(timeZone)) return { error: 'timeZone' }
  const members = Array.isArray(raw.members) ? [...new Set(raw.members.map(String))] : []
  if (members.length === 0) return { error: 'members' }
  if (members.length > MAX_MEMBERS || members.some((m) => !orgMembers.has(m))) {
    return { error: 'notMember' }
  }
  const shiftDays = Math.round(Number(raw.shiftDays))
  if (!Number.isFinite(shiftDays) || shiftDays < 1 || shiftDays > 28) return { error: 'shiftDays' }
  const startsOn = String(raw.startsOn ?? '')
  if (!DAY.test(startsOn) || Number.isNaN(Date.parse(`${startsOn}T00:00:00Z`))) {
    return { error: 'startsOn' }
  }
  const handoffTime = String(raw.handoffTime ?? '09:00')
  if (!TIME.test(handoffTime)) return { error: 'handoffTime' }
  const hours = hoursOf(raw.hours)
  if ('error' in hours) return hours
  return { value: { timeZone, members, shiftDays, startsOn, handoffTime, hours: hours.value } }
}

/**
 * A schedule from the form or the tools: its own rotation (the first layer)
 * and the layers over it. A layer's error names it: `{ error, layer }`, the
 * layer counted from 2 as the panel shows it.
 */
export function scheduleInputOf(
  raw: RotationRaw & { name?: unknown; layers?: unknown },
  orgMembers: Set<string>,
): Checked<ScheduleInput> & { layer?: number } {
  const name = String(raw.name ?? '').trim()
  if (!name || name.length > 80) return { error: 'name' }
  const base = rotationOf(raw, orgMembers)
  if ('error' in base) return { ...base, layer: 1 }
  const rawLayers = raw.layers === undefined || raw.layers === null ? [] : raw.layers
  if (!Array.isArray(rawLayers)) return { error: 'layers' }
  if (rawLayers.length > MAX_LAYERS) return { error: 'tooManyLayers' }
  const layers: Layer[] = []
  for (const [index, item] of rawLayers.entries()) {
    const value = (item ?? {}) as RotationRaw & { name?: unknown }
    const layerName = String(value.name ?? '').trim()
    if (!layerName || layerName.length > 40) return { error: 'layerName', layer: index + 2 }
    const checked = rotationOf(value, orgMembers)
    if ('error' in checked) return { ...checked, layer: index + 2 }
    layers.push({ name: layerName, ...checked.value })
  }
  return { value: { name, ...base.value, layers } }
}

/** A local date and time ("2026-12-20T09:00") in a zone, as an instant. */
export function localInstant(value: unknown, timeZone: string): Date | null {
  const match = LOCAL.exec(String(value ?? ''))
  if (!match) return null
  const at = zonedInstant(match[1] as string, match[2] as string, timeZone)
  return Number.isNaN(at.getTime()) ? null : at
}

/** The same instant as a local "2026-12-20T09:00" in a zone, for a datetime-local field. */
export function localValue(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

/** The longest override: a quarter. */
export const MAX_OVERRIDE_DAYS = 92

export function overrideSpanOf(
  from: unknown,
  to: unknown,
  timeZone: string,
): Checked<{ startsAt: Date; endsAt: Date }> {
  const startsAt = from instanceof Date ? from : localInstant(from, timeZone)
  const endsAt = to instanceof Date ? to : localInstant(to, timeZone)
  if (!startsAt || !endsAt) return { error: 'when' }
  if (endsAt <= startsAt) return { error: 'order' }
  if (endsAt.getTime() - startsAt.getTime() > MAX_OVERRIDE_DAYS * 86_400_000) {
    return { error: 'tooLong' }
  }
  return { value: { startsAt, endsAt } }
}

export function policyInputOf(
  raw: {
    name?: unknown
    projectIds?: unknown
    groupIds?: unknown
    steps?: unknown
    repeat?: unknown
    enabled?: unknown
  },
  known: { schedules: Set<string>; people: Set<string>; channels: Set<string> },
): Checked<PolicyInput> {
  const name = String(raw.name ?? '').trim()
  if (!name || name.length > 80) return { error: 'name' }
  const ids = (value: unknown) => (Array.isArray(value) ? [...new Set(value.map(String))] : [])
  if (Array.isArray(raw.steps) && raw.steps.length > MAX_STEPS) return { error: 'tooManySteps' }
  const steps = parseEscalationSteps(raw.steps)
  if (steps.length === 0) return { error: 'noSteps' }
  for (const step of steps) {
    if (step.targets.length === 0) return { error: 'emptyStep' }
    for (const target of step.targets) {
      const set =
        target.kind === 'oncall'
          ? known.schedules
          : target.kind === 'person'
            ? known.people
            : known.channels
      if (!set.has(target.id)) return { error: 'unknownTarget' }
    }
  }
  const repeat = Math.round(Number(raw.repeat ?? 0))
  if (!Number.isFinite(repeat) || repeat < 0 || repeat > MAX_REPEAT) return { error: 'repeat' }
  return {
    value: {
      name,
      projectIds: ids(raw.projectIds),
      groupIds: ids(raw.groupIds),
      steps,
      repeat,
      enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
    },
  }
}

export { MAX_LAYERS, MAX_REPEAT, MAX_STEPS, STEP_MINUTES }

/**
 * Days of the week (1 Monday ... 7 Sunday) as people say them: "every day",
 * "weekdays", or the short names in order ("Sat, Sun").
 */
export function daysText(
  days: number[],
  locale: string,
  words: { every: string; weekdays: string },
): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b)
  if (sorted.length === 7) return words.every
  if (sorted.join() === '1,2,3,4,5') return words.weekdays
  const name = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
  // 2026-12-14 is a Monday.
  return sorted.map((d) => name.format(new Date(Date.UTC(2026, 11, 13 + d)))).join(', ')
}
