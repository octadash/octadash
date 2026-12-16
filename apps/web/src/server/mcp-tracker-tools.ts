import { allows, getIncident, getIssue, listProjects } from '@octadash/db'
import { TRACKERS } from '@octadash/integrations'
import { z } from 'zod'
import { issueTitle } from '@/lib/errors'
import { services } from './context'
import { panelUrl, type Tool } from './mcp-shared'
import {
  emergencyDraft,
  errorIssueDraft,
  externalIssuesOf,
  listTrackers,
  openExternalIssue,
  personName,
  removeTracker,
  TRACKER_ERRORS,
} from './trackers'

/**
 * Issue trackers: open an issue in GitHub Issues, Linear or Jira from an error
 * issue or an emergency, as "Open issue" does in the panel. Connecting takes
 * a token, so it stays in the panel: the tool answers with the page.
 */

const page = (path: string) => `${panelUrl(services().env.OCTADASH_URL)}${path}`

async function oneTracker(orgId: string, chosen: unknown) {
  const all = await listTrackers(orgId)
  if (all.length === 0)
    throw new Error(
      `No issue tracker is connected yet. Connect one at ${page('/settings/integrations')} (Issue trackers).`,
    )
  const wanted = String(chosen ?? '')
    .trim()
    .toLowerCase()
  if (!wanted && all.length === 1) return all[0] as (typeof all)[number]
  const found = all.filter(
    (t) =>
      t.id === wanted ||
      t.name.toLowerCase() === wanted ||
      t.place.toLowerCase() === wanted ||
      t.tracker.id === wanted,
  )
  if (found.length !== 1)
    throw new Error(
      `Name the tracker. Trackers: ${all.map((t) => `${t.name} (${t.id})`).join(', ')}.`,
    )
  return found[0] as (typeof all)[number]
}

export const TRACKER_TOOLS: Tool[] = [
  {
    name: 'issue_trackers',
    needs: [['errors', 'read']],
    title: 'Issue trackers',
    description:
      'The issue trackers connected (GitHub Issues, Linear, Jira), each with where its issues go (a repository, a team key, a project key) and whether its last issue failed. With issue or emergency, also the issues already opened from it.',
    input: z.object({
      issue: z
        .string()
        .optional()
        .describe('An error issue id: also list the issues opened from it.'),
      emergency: z
        .string()
        .optional()
        .describe('An emergency id: also list the issues opened from it.'),
    }),
    async run(input, { orgId }) {
      const trackers = (await listTrackers(orgId)).map((t) => ({
        id: t.id,
        name: t.name,
        tracker: t.tracker.id,
        place: t.place,
        failing: t.row.status === 'failing' ? (t.row.last_error ?? true) : false,
      }))
      const opened = async (subject: 'issue' | 'emergency', id: unknown) =>
        typeof id === 'string' && id
          ? (await externalIssuesOf(orgId, subject, id)).map((i) => ({
              ...i,
              createdAt: i.createdAt.toISOString(),
            }))
          : undefined
      return {
        trackers,
        connectAt: page('/settings/integrations'),
        openedFromIssue: await opened('issue', input.issue),
        openedFromEmergency: await opened('emergency', input.emergency),
        kinds: TRACKERS.map((k) => k.id),
      }
    },
  },
  {
    name: 'open_tracker_issue',
    writes: true,
    needs: [['errors', 'write']],
    title: 'Open an issue in GitHub, Linear or Jira',
    description:
      'Opens an issue on a connected tracker from an error issue (issue id) or an emergency (emergency id; the token also needs write on alerts), as "Open issue" in the panel, and keeps the link there. title and body are optional: when left out, Octadash writes them as the panel does (the error with its stack, or the emergency with its product and start). The body is Markdown and always ends with the link back to Octadash. Opens a new issue each call; check issue_trackers first for one already opened.',
    input: z.object({
      issue: z.string().optional().describe('The error issue id (from list_issues).'),
      emergency: z.string().optional().describe('The emergency id (from open_emergencies).'),
      tracker: z
        .string()
        .optional()
        .describe('The tracker connection (id, name or place); the only one when left out.'),
      title: z.string().max(250).optional(),
      body: z.string().max(60_000).optional(),
    }),
    async run(input, { orgId, userId, scopes }) {
      const issueId = typeof input.issue === 'string' ? input.issue.trim() : ''
      const emergencyId = typeof input.emergency === 'string' ? input.emergency.trim() : ''
      if (Boolean(issueId) === Boolean(emergencyId))
        throw new Error('Give either issue or emergency.')
      if (emergencyId && !allows(scopes, 'alerts', 'write'))
        throw new Error('Opening an issue from an emergency needs write on alerts.')
      const chosen = await oneTracker(orgId, input.tracker)
      const { db } = services()
      const base = panelUrl(services().env.OCTADASH_URL)
      let draft: { title: string; body: string }
      if (issueId) {
        const issue = /^[0-9a-f-]{36}$/i.test(issueId) ? await getIssue(db, orgId, issueId) : null
        if (!issue) throw new Error(TRACKER_ERRORS.subject)
        const product = (await listProjects(db, orgId)).find((p) => p.id === issue.project_id)
        draft = errorIssueDraft({
          title: issueTitle(issue),
          culprit: issue.culprit,
          product: product?.name ?? '',
          handled: issue.handled,
          platform: issue.platform,
          events: issue.times_seen,
          people: 0,
          firstSeen: issue.first_seen,
          lastSeen: issue.last_seen,
          release: issue.last_release,
          frames: [],
          link: `${base}/p/${product?.slug ?? ''}/errors/${issue.id}`,
        })
        draft.body = draft.body.replace(/^- Last 30 days: .*$/m, `- Seen ${issue.times_seen} times`)
      } else {
        const incident = /^[0-9a-f-]{36}$/i.test(emergencyId)
          ? await getIncident(db, orgId, emergencyId)
          : null
        if (!incident) throw new Error(TRACKER_ERRORS.subject)
        const data = (incident.data ?? {}) as Record<string, unknown>
        draft = emergencyDraft({
          title: `${incident.kind.replaceAll('_', ' ')}${typeof data.name === 'string' && data.name ? ` (${data.name})` : ''}`,
          summary: incident.resolved_at
            ? `Ended ${incident.resolved_at.toISOString()}.`
            : 'Still open.',
          product: incident.project_name,
          startedAt: incident.started_at,
          link: `${base}/p/${incident.project_slug}/emergencies/${incident.id}`,
        })
      }
      const result = await openExternalIssue(orgId, {
        connection: chosen.id,
        subject: issueId ? 'issue' : 'emergency',
        subjectId: issueId || emergencyId,
        title: typeof input.title === 'string' && input.title.trim() ? input.title : draft.title,
        body: typeof input.body === 'string' && input.body.trim() ? input.body : draft.body,
        createdBy: `${await personName(userId)} (AI app)`,
      })
      if (!result.ok) throw new Error(result.message ?? TRACKER_ERRORS[result.error])
      return { key: result.key, url: result.url, tracker: result.tracker }
    },
  },
  {
    name: 'connect_issue_tracker',
    needs: [['settings', 'write']],
    title: 'Connect GitHub Issues, Linear or Jira',
    description:
      'Connecting a tracker takes its token, and a token never goes through the chat: this answers with the panel page (Settings › Integrations › Issue trackers) where the person picks the tracker, pastes the token and says where issues go, and what each tracker needs. Check with issue_trackers afterwards.',
    input: z.object({
      tracker: z.enum(['github_issues', 'linear', 'jira']).optional(),
    }),
    async run(input) {
      const kinds = TRACKERS.filter((k) => !input.tracker || k.id === input.tracker)
      return {
        page: page('/settings/integrations#trackers-title'),
        next: 'Open the page, press Connect a tracker, pick it, paste the token and the place.',
        trackers: kinds.map((k) => ({
          id: k.id,
          name: k.name,
          place: `${k.placeWord.en}, as ${k.placeExample}`,
          token: k.tokenHelp.en,
        })),
      }
    },
  },
  {
    name: 'remove_issue_tracker',
    needs: [
      ['settings', 'write'],
      ['settings', 'delete'],
    ],
    deletes: true,
    title: 'Remove an issue tracker',
    description:
      'Removes a tracker connection and its token. Issues already opened stay on the tracker, and their links stay on the errors and emergencies.',
    input: z.object({
      tracker: z.string().describe('The tracker connection (id, name or place).'),
    }),
    async run(input, { orgId }) {
      const chosen = await oneTracker(orgId, input.tracker)
      const result = await removeTracker(orgId, chosen.id)
      if (!result.ok) throw new Error(TRACKER_ERRORS[result.error])
      return { removed: chosen.name }
    },
  },
]
