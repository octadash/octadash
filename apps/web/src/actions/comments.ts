'use server'

import { COMMENT_MAX, deleteIssueComment } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { commentOnIssue } from '@/server/comments'
import { services } from '@/server/context'
import { canManage, requireOperator } from '@/server/session'
import { seesIssue } from '@/server/visible'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A comment on an error issue; the members it mentions hear about it. Any member can. */
export async function addIssueCommentAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('comments')
  const { org, user } = await requireOperator()
  const issueId = String(formData.get('issue') ?? '')
  const body = String(formData.get('comment') ?? '').trim()
  if (!UUID.test(issueId) || !body) return { error: t('write') }
  if (!(await seesIssue(services().db, org.id, issueId))) return { error: t('gone') }
  if (body.length > COMMENT_MAX) return { error: t('tooLong', { max: COMMENT_MAX }) }
  const added = await commentOnIssue({
    orgId: org.id,
    author: { id: user.id, name: user.name?.trim() || user.email },
    issueId,
    body,
    mentionIds: formData
      .getAll('mention')
      .map(String)
      .filter((id) => UUID.test(id)),
  })
  if (!added) return { error: t('gone') }
  await audit(
    'add_comment',
    {
      id: added.comment.id,
      name: added.issue ? `${added.issue.type}: ${added.issue.value}`.slice(0, 200) : null,
      projectId: added.comment.project_id,
    },
    {
      comment: body,
      ...(added.mentioned.length > 0 ? { mentioned: added.mentioned.map((m) => m.name) } : {}),
    },
  )
  revalidatePath('/p/[slug]/errors/[issue]', 'page')
  return { done: true }
}

/** Deletes a comment: its author, or an owner or admin. */
export async function deleteIssueCommentAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('comments')
  const { org, user } = await requireOperator()
  const id = String(formData.get('comment') ?? '')
  if (!UUID.test(id)) return { error: t('gone') }
  const gone = await deleteIssueComment(services().db, org.id, id, user.id, canManage(org.role))
  if (!gone) return { error: t('gone') }
  await audit('delete_comment', { id: gone.id, projectId: gone.project_id }, { comment: gone.body })
  revalidatePath('/p/[slug]/errors/[issue]', 'page')
  return { done: true }
}
