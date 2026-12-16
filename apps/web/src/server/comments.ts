import {
  addIncidentNote,
  addIssueComment,
  getIncident,
  getIssue,
  listProjects,
  type Mentioned,
  memberNames,
  resolveMentions,
} from '@octadash/db'
import { issueTitle } from '@/lib/errors'
import { services } from './context'
import { tellMentioned } from './mentions'

/**
 * Comments on errors and notes on emergencies, with mentions, shared by the
 * panel and the MCP tools so both tell the same people the same way.
 */

interface Author {
  id: string
  name: string
}

/** The person behind a token or an AI app, named for the message. */
export async function authorOf(userId: string): Promise<Author> {
  const names = await memberNames(services().db, [userId])
  return { id: userId, name: names.get(userId) ?? '?' }
}

/** Members named by an AI app ("Ana", "ana@example.com"), as ids; an unknown name is an error. */
export async function mentionIdsOf(orgId: string, names: string[] | undefined) {
  const ids: string[] = []
  for (const name of names ?? []) {
    const word = name.trim().replace(/\s+/g, '')
    if (!word) continue
    const found = await resolveMentions(services().db, orgId, null, [], `@${word}`)
    if (found.length === 0) throw new Error(`No member named "${name}". See organization.`)
    ids.push(...found.map((m) => m.id))
  }
  return [...new Set(ids)]
}

/** A note on an emergency; the members it mentions hear about it. Null when it is not there. */
export async function noteOnEmergency(input: {
  orgId: string
  author: Author
  incidentId: string
  body: string
  mentionIds: string[]
}): Promise<{ mentioned: Mentioned[] } | null> {
  const { db } = services()
  const incident = await getIncident(db, input.orgId, input.incidentId)
  if (!incident) return null
  const mentioned = await resolveMentions(
    db,
    input.orgId,
    input.author.id,
    input.mentionIds,
    input.body,
    incident.project_id,
  )
  const added = await addIncidentNote(
    db,
    input.orgId,
    input.incidentId,
    input.author.id,
    input.body,
    new Date(),
    mentioned.map((m) => m.id),
  )
  if (!added) return null
  const data = (incident.data ?? {}) as Record<string, unknown>
  tellMentioned({
    orgId: input.orgId,
    author: input.author.name,
    mentioned,
    where: typeof data.name === 'string' ? data.name : incident.kind,
    body: input.body,
    path: `/p/${incident.project_slug}/emergencies/${incident.id}`,
    project: { id: incident.project_id, name: incident.project_name },
    incidentId: incident.id,
  })
  return { mentioned }
}

/** A comment on an error issue; the members it mentions hear about it. Null when it is not there. */
export async function commentOnIssue(input: {
  orgId: string
  author: Author
  issueId: string
  body: string
  mentionIds: string[]
}) {
  const { db } = services()
  const issue = await getIssue(db, input.orgId, input.issueId)
  if (!issue) return null
  const mentioned = await resolveMentions(
    db,
    input.orgId,
    input.author.id,
    input.mentionIds,
    input.body,
    issue.project_id,
  )
  const comment = await addIssueComment(db, {
    orgId: input.orgId,
    issueId: input.issueId,
    authorId: input.author.id,
    body: input.body,
    mentions: mentioned.map((m) => m.id),
  })
  if (!comment) return null
  const product = (await listProjects(db, input.orgId)).find((p) => p.id === comment.project_id)
  if (product) {
    tellMentioned({
      orgId: input.orgId,
      author: input.author.name,
      mentioned,
      where: issueTitle(issue),
      body: input.body,
      path: `/p/${product.slug}/errors/${issue.id}`,
      project: { id: product.id, name: product.name },
    })
  }
  return { comment, mentioned, product, issue }
}
