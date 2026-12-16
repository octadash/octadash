import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import { listGroups } from './groups'
import { listMemberAccess, seesEverything, visibleProjectIds } from './member-access'
import { listProjects } from './projects'

/**
 * Comments with mentions, on an error issue (`issue_comment`) and on an
 * emergency (its notes, in `incident_event`). A mention names a member of the
 * organization; whoever wrote it is never mentioned by their own comment.
 */

export const COMMENT_MAX = 4000

export interface Mentioned {
  id: string
  name: string
}

/** A word after "@": letters, digits, dots, dashes and underscores. */
const AT = /(?:^|[^\w@])@([\p{L}\p{N}._-]+)/gu

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * The members a comment mentions: the ones picked (`ids`) and the ones written
 * as "@Ana", "@ana.souza" or "@AnaSouza" (first name, whole name without
 * spaces, or the e-mail before the "@"). Only members of the organization
 * who see the product (`projectId`), and never the author.
 */
export async function resolveMentions(
  db: Db,
  orgId: string,
  authorId: string | null,
  ids: string[],
  text: string,
  projectId?: string,
): Promise<Mentioned[]> {
  let members = await db
    .selectFrom('auth_member')
    .innerJoin('auth_user', 'auth_user.id', 'auth_member.userId')
    .select(['auth_user.id', 'auth_user.name', 'auth_user.email', 'auth_member.role'])
    .where('auth_member.organizationId', '=', orgId)
    .execute()
  if (projectId && members.some((m) => !seesEverything(m.role))) {
    const [limits, projects, groups] = await Promise.all([
      listMemberAccess(db, orgId),
      listProjects(db, orgId),
      listGroups(db, orgId),
    ])
    members = members.filter((m) => {
      const limit = seesEverything(m.role) ? undefined : limits.get(m.id)
      return !limit || visibleProjectIds(limit, projects, groups).includes(projectId)
    })
  }
  const words = [...text.matchAll(AT)].map((m) => fold(m[1] ?? '').replace(/[._-]+$/, ''))
  const picked = new Set(ids)
  const out: Mentioned[] = []
  for (const member of members) {
    if (member.id === authorId) continue
    const name = fold(member.name ?? '')
    const keys = new Set(
      [
        name.split(/\s+/)[0],
        name.replace(/\s+/g, ''),
        fold(member.email.split('@')[0] ?? ''),
      ].filter((k): k is string => Boolean(k)),
    )
    if (picked.has(member.id) || words.some((w) => keys.has(w))) {
      out.push({ id: member.id, name: member.name || member.email })
    }
  }
  return out
}

/** Names of members by id, for showing whom a comment mentioned. */
export async function memberNames(db: Db, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectFrom('auth_user')
    .select(['id', 'name', 'email'])
    .where('id', 'in', [...new Set(ids)])
    .execute()
  return new Map(rows.map((r) => [r.id, r.name || r.email]))
}

/** Adds a comment to an issue of the organization; null when the issue is not there. */
export async function addIssueComment(
  db: Db,
  input: {
    orgId: string
    issueId: string
    authorId: string
    body: string
    mentions: string[]
    at?: Date
  },
) {
  const issue = await db
    .selectFrom('error_issue')
    .select(['id', 'project_id'])
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.issueId)
    .executeTakeFirst()
  if (!issue) return null
  return db
    .insertInto('issue_comment')
    .values({
      id: uuidv7(),
      org_id: input.orgId,
      project_id: issue.project_id,
      issue_id: issue.id,
      author_id: input.authorId,
      body: input.body.slice(0, COMMENT_MAX),
      mentions: input.mentions,
      created_at: input.at ?? new Date(),
    })
    .returningAll()
    .executeTakeFirstOrThrow()
}

export interface IssueComment {
  id: string
  authorId: string | null
  authorName: string
  body: string
  mentions: Mentioned[]
  at: Date
}

/** An issue's comments, oldest first; deleted ones are left out. */
export async function listIssueComments(
  db: Db,
  orgId: string,
  issueId: string,
): Promise<IssueComment[]> {
  const rows = await db
    .selectFrom('issue_comment')
    .leftJoin('auth_user', 'auth_user.id', 'issue_comment.author_id')
    .select([
      'issue_comment.id',
      'issue_comment.author_id',
      'issue_comment.body',
      'issue_comment.mentions',
      'issue_comment.created_at',
      'auth_user.name',
      'auth_user.email',
    ])
    .where('issue_comment.org_id', '=', orgId)
    .where('issue_comment.issue_id', '=', issueId)
    .where('issue_comment.deleted_at', 'is', null)
    .orderBy('issue_comment.created_at')
    .orderBy('issue_comment.id')
    .execute()
  const names = await memberNames(
    db,
    rows.flatMap((r) => r.mentions),
  )
  return rows.map((r) => ({
    id: r.id,
    authorId: r.author_id,
    authorName: r.name || r.email || '?',
    body: r.body,
    mentions: r.mentions.map((id) => ({ id, name: names.get(id) ?? '?' })),
    at: r.created_at,
  }))
}

/**
 * Deletes a comment: its author can, and so can an owner or admin
 * (`anyone`). It stays in the database, hidden, so the audit log still
 * points somewhere. Returns the comment, or null when not allowed or gone.
 */
export async function deleteIssueComment(
  db: Db,
  orgId: string,
  id: string,
  userId: string,
  anyone: boolean,
) {
  let query = db
    .updateTable('issue_comment')
    .set({ deleted_at: new Date() })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
  if (!anyone) query = query.where('author_id', '=', userId)
  return (
    (await query.returning(['id', 'issue_id', 'project_id', 'body']).executeTakeFirst()) ?? null
  )
}
