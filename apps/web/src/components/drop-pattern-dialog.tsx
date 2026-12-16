'use client'

import { useState } from 'react'
import { dropLogPatternAction } from '@/actions/ingest-limits'
import { ActionForm } from './action-form'
import { SubmitButton } from './submit-button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog'
import { Button } from './ui/button'

/**
 * Logs › Patterns: stop storing one pattern's lines. Each source that sent
 * them gets a drop rule on the pattern, which Settings › Usage and limits
 * lists and undoes; what it leaves out is counted there.
 */
export function DropPatternDialog({
  pattern,
  example,
  sources,
  labels,
}: {
  pattern: string
  example: string
  sources: { id: string; name: string }[]
  labels: {
    trigger: string
    triggerLabel: string
    title: string
    body: string
    sources: string
    confirm: string
    cancel: string
  }
}) {
  const [open, setOpen] = useState(false)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={labels.triggerLabel}
          className="text-muted-foreground hover:text-destructive"
        >
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <p className="line-clamp-3 rounded-md bg-muted px-3 py-2 font-mono text-xs break-all">
          {example}
        </p>
        <p className="text-sm text-muted-foreground">
          {labels.sources} {sources.map((s) => s.name).join(', ')}
        </p>
        <ActionForm
          action={dropLogPatternAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-3"
        >
          <input type="hidden" name="pattern" value={pattern} />
          <input type="hidden" name="example" value={example.slice(0, 200)} />
          {sources.map((s) => (
            <input key={s.id} type="hidden" name="source" value={s.id} />
          ))}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.confirm}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
