'use client'

import { useState } from 'react'
import { addIssueCommentAction, deleteIssueCommentAction } from '@/actions/comments'
import { ActionForm } from './action-form'
import { type MentionLabels, MentionPicker } from './mention-picker'
import { SubmitButton } from './submit-button'
import { Textarea } from './ui/textarea'

/** Writes a comment on an issue, with the members it tells. Empties itself after each one. */
export function IssueCommentForm({
  issueId,
  members,
  labels,
}: {
  issueId: string
  members: { id: string; name: string }[]
  labels: { placeholder: string; add: string; max: number; mention: MentionLabels }
}) {
  const [round, setRound] = useState(0)
  return (
    <ActionForm
      key={round}
      action={addIssueCommentAction}
      onDone={() => setRound((n) => n + 1)}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="issue" value={issueId} />
      <Textarea
        name="comment"
        required
        rows={3}
        maxLength={labels.max}
        placeholder={labels.placeholder}
        aria-label={labels.placeholder}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <MentionPicker members={members} labels={labels.mention} />
        <SubmitButton variant="secondary">{labels.add}</SubmitButton>
      </div>
    </ActionForm>
  )
}

/** Deletes one comment, for its author or an owner or admin. */
export function DeleteCommentButton({ commentId, label }: { commentId: string; label: string }) {
  return (
    <ActionForm action={deleteIssueCommentAction}>
      <input type="hidden" name="comment" value={commentId} />
      <SubmitButton variant="ghost" size="sm">
        {label}
      </SubmitButton>
    </ActionForm>
  )
}
