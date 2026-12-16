import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  createConnection,
  deleteConnection,
  getConnection,
  getIncident,
  getIssue,
  lastTrackerOf,
  listConnections,
  listExternalIssues,
  markConnection,
  saveExternalIssue,
} from '@octadash/db'
import { type Tracker, TrackerError, type TrackerPlace, tracker } from '@octadash/integrations'
import { services } from './context'

/**
 * Issue trackers (GitHub Issues, Linear, Jira): an organization connection
 * with a token, and one place issues go (a repository, a team, a project).
 * Octadash only opens issues there, from an error issue or an emergency, and
 * keeps the link.
 */

export type TrackerFailure = 'tracker' | 'notFound' | 'subject' | 'title' | 'token'

export type TrackerResult<T = object> =
  ({ ok: true } & T) | { ok: false; error: TrackerFailure; message?: string }

export const TRACKER_ERRORS: Record<TrackerFailure, string> = {
  tracker: 'Pick GitHub Issues, Linear or Jira.',
  notFound: 'No such tracker connection.',
  subject: 'No such error issue or emergency.',
  title: 'Give a title (up to 250 characters).',
  token: 'The tracker refused it.',
}

const TIMEOUT = 15_000

function secretsOf(row: { secrets: string }) {
  const stored = JSON.parse(row.secrets || '{}') as Record<string, string>
  const { OCTADASH_SECRET } = services().env
  try {
    return {
      token: stored.key ? decryptSecret(stored.key, OCTADASH_SECRET) : '',
      place: stored.place
        ? (JSON.parse(decryptSecret(stored.place, OCTADASH_SECRET)) as TrackerPlace)
        : { place: '' },
    }
  } catch {
    return { token: '', place: { place: '' } as TrackerPlace }
  }
}

/** Where a connection opens issues: not secret, shown on its page. */
export function trackerPlace(row: { secrets: string }): TrackerPlace {
  return secretsOf(row).place
}

/** A tracker connection of the organization, or null. */
export async function trackerConnection(orgId: string, id: string) {
  const row = await getConnection(services().db, orgId, id)
  return row && tracker(row.integration) ? row : null
}

/** Every tracker connection of the organization, for the "Open issue" picker. */
export async function listTrackers(orgId: string) {
  const rows = await listConnections(services().db, orgId)
  return rows.flatMap((row) => {
    const kind = tracker(row.integration)
    if (!kind) return []
    const place = trackerPlace(row)
    return [{ id: row.id, name: row.name, tracker: kind, place: place.place, row }]
  })
}

/** "Connect": checks the token reaches the place, then keeps both encrypted. */
export async function connectTracker(
  orgId: string,
  input: {
    tracker: string
    token: string
    place: string
    site?: string
    email?: string
    issueType?: string
    name?: string
  },
): Promise<TrackerResult<{ id: string }>> {
  const kind = tracker(input.tracker)
  if (!kind) return { ok: false, error: 'tracker' }
  const token = input.token.trim()
  const place: TrackerPlace = {
    place: input.place.trim(),
    ...(kind.id === 'jira'
      ? {
          site: input.site?.trim(),
          email: input.email?.trim(),
          issueType: input.issueType?.trim() || 'Bug',
        }
      : {}),
  }
  if (kind.id === 'jira') place.place = place.place.toUpperCase()
  if (!token || token.length > 500)
    return { ok: false, error: 'token', message: 'Paste the token.' }
  let shown: string
  try {
    shown = await kind.check(place, token, { fetch, signal: AbortSignal.timeout(TIMEOUT) })
  } catch (err) {
    return { ok: false, error: 'token', message: messageOf(err) }
  }
  const { db, env } = services()
  const row = await createConnection(db, orgId, randomUUID(), {
    integration: kind.id,
    name: input.name?.trim().slice(0, 80) || `${kind.name} · ${shown}`.slice(0, 80),
    secrets: JSON.stringify({
      key: encryptSecret(token, env.OCTADASH_SECRET),
      place: encryptSecret(JSON.stringify(place), env.OCTADASH_SECRET),
    }),
    keyHint: token.slice(-4),
    webhookToken: randomBytes(16).toString('hex'),
  })
  await markConnection(db, row.id, { status: 'ok', syncedAt: new Date() })
  return { ok: true, id: row.id }
}

export async function removeTracker(orgId: string, id: string): Promise<TrackerResult> {
  const row = await trackerConnection(orgId, id)
  if (!row) return { ok: false, error: 'notFound' }
  await deleteConnection(services().db, orgId, id)
  return { ok: true }
}

function messageOf(err: unknown) {
  return err instanceof TrackerError ? err.message : 'Could not reach it. Try again.'
}

/** What an error issue or emergency is: its product and its page. */
async function subjectOf(orgId: string, subject: 'issue' | 'emergency', id: string) {
  const { db, env } = services()
  const base = env.OCTADASH_URL.replace(/\/$/, '')
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  if (subject === 'issue') {
    const issue = await getIssue(db, orgId, id)
    if (!issue) return null
    const project = await db
      .selectFrom('project')
      .select(['id', 'slug', 'name'])
      .where('id', '=', issue.project_id)
      .executeTakeFirst()
    if (!project) return null
    return { projectId: project.id, link: `${base}/p/${project.slug}/errors/${issue.id}` }
  }
  const incident = await getIncident(db, orgId, id)
  if (!incident) return null
  return {
    projectId: incident.project_id,
    link: `${base}/p/${incident.project_slug}/emergencies/${incident.id}`,
  }
}

/**
 * Opens an issue on the tracker for an error issue or an emergency, and keeps
 * the link. The body always ends with the way back to Octadash.
 */
export async function openExternalIssue(
  orgId: string,
  input: {
    connection: string
    subject: 'issue' | 'emergency'
    subjectId: string
    title: string
    body: string
    createdBy: string
  },
): Promise<TrackerResult<{ key: string; url: string; tracker: string }>> {
  const row = await trackerConnection(orgId, input.connection)
  if (!row) return { ok: false, error: 'notFound' }
  const kind = tracker(row.integration) as Tracker
  const found = await subjectOf(orgId, input.subject, input.subjectId)
  if (!found) return { ok: false, error: 'subject' }
  const title = input.title.trim().replace(/\s+/g, ' ')
  if (!title || title.length > 250) return { ok: false, error: 'title' }
  const back = `Octadash: ${found.link}`
  const body = input.body.includes(found.link)
    ? input.body.trim()
    : `${input.body.trim()}\n\n${back}`.trim()
  const { token, place } = secretsOf(row)
  const { db } = services()
  let made: Awaited<ReturnType<Tracker['open']>>
  try {
    made = await kind.open(
      place,
      token,
      { title, body: body.slice(0, 60_000) },
      { fetch, signal: AbortSignal.timeout(TIMEOUT) },
    )
  } catch (err) {
    const message = messageOf(err)
    await markConnection(db, row.id, { status: 'failing', lastError: message })
    return { ok: false, error: 'token', message }
  }
  await markConnection(db, row.id, { status: 'ok', lastError: null, syncedAt: new Date() })
  await saveExternalIssue(db, {
    orgId,
    projectId: found.projectId,
    connectionId: row.id,
    subject: input.subject,
    subjectId: input.subjectId,
    tracker: kind.id,
    externalId: made.id,
    key: made.key,
    url: made.url,
    title,
    createdBy: input.createdBy,
  })
  return { ok: true, key: made.key, url: made.url, tracker: kind.name }
}

/** The issues opened from one error issue or emergency, with the tracker's name. */
export async function externalIssuesOf(orgId: string, subject: 'issue' | 'emergency', id: string) {
  const rows = await listExternalIssues(services().db, orgId, subject, id)
  return rows.map((r) => ({
    key: r.key,
    url: r.url,
    title: r.title,
    tracker: tracker(r.tracker)?.name ?? r.tracker,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

/** The trackers to offer, the one this product used last first. */
export async function trackerChoices(orgId: string, projectId: string) {
  const [all, last] = await Promise.all([
    listTrackers(orgId),
    lastTrackerOf(services().db, orgId, projectId),
  ])
  const sorted = [...all].sort((a, b) => Number(b.id === last) - Number(a.id === last))
  return sorted.map((t) => ({
    id: t.id,
    label: `${t.tracker.name} · ${t.place}`,
  }))
}

/** A person's name, for "opened by". */
export async function personName(userId: string) {
  const row = await services()
    .db.selectFrom('auth_user')
    .select('name')
    .where('id', '=', userId)
    .executeTakeFirst()
  return row?.name || 'Someone'
}

/** The words an issue starts with, for an error issue: the panel and the MCP write the same. */
export function errorIssueDraft(input: {
  title: string
  culprit: string
  product: string
  handled: boolean
  platform: string
  events: number
  people: number
  firstSeen: Date
  lastSeen: Date
  release: string
  frames: { function: string; filename: string; lineno?: number; in_app: boolean }[]
  link: string
}) {
  const frames = input.frames.filter((f) => f.in_app)
  const shown = (frames.length > 0 ? frames : input.frames).slice(-8).reverse()
  const lines = [
    `**${input.title}**`,
    input.culprit ? `\`${input.culprit}\`` : '',
    '',
    `- Product: ${input.product}`,
    `- ${input.handled ? 'Handled' : 'Unhandled'}${input.platform ? `, ${input.platform}` : ''}`,
    `- Last 30 days: ${input.events} events, ${input.people} people`,
    `- First seen: ${input.firstSeen.toISOString()}; last seen: ${input.lastSeen.toISOString()}`,
    input.release ? `- Release: ${input.release}` : '',
  ].filter((l, i) => l !== '' || i === 2)
  const stack =
    shown.length > 0
      ? [
          '',
          '```',
          ...shown.map(
            (f) =>
              `at ${f.function || '?'} (${f.filename || '?'}${f.lineno ? `:${f.lineno}` : ''})`,
          ),
          '```',
        ]
      : []
  return {
    title: input.title.slice(0, 250),
    body: [...lines, ...stack, '', `Octadash: ${input.link}`].join('\n'),
  }
}

/** The words an issue starts with, for an emergency. */
export function emergencyDraft(input: {
  title: string
  summary: string
  product: string
  startedAt: Date
  link: string
  deploys?: string[]
}) {
  return {
    title: `${input.product}: ${input.title}`.slice(0, 250),
    body: [
      input.summary,
      '',
      `- Product: ${input.product}`,
      `- Started: ${input.startedAt.toISOString()}`,
      ...(input.deploys?.length ? [`- Deploys before it: ${input.deploys.join('; ')}`] : []),
      '',
      `Octadash: ${input.link}`,
    ].join('\n'),
  }
}
