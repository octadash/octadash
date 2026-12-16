'use client'

import { FileTextIcon, PaperclipIcon, Trash2Icon } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'

export interface ExpenseReceiptLabels {
  title: string
  info: string
  download: string
  remove: string
  attach: string
  replace: string
  file: string
  noStorage: string
  errors: Record<'notFound' | 'type' | 'size' | 'empty' | 'noStorage' | 'failed', string>
}

/**
 * "Receipt" in the Edit expense dialog: the file attached, to download or
 * remove, and a field to attach one (a PDF or a photo up to 10 MB). Sent to
 * /api/expenses/<id>/receipt, not through the form's action, so a big photo
 * never hits the action's size limit.
 */
export function ExpenseReceipt({
  expenseId,
  receipt,
  storage,
  labels,
}: {
  expenseId: string
  receipt: { name: string; size: string } | null
  storage: boolean
  labels: ExpenseReceiptLabels
}) {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const href = `/api/expenses/${expenseId}/receipt`

  const send = async (method: 'POST' | 'DELETE', body?: FormData) => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(href, { method, body })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null
        const code = data?.error as keyof ExpenseReceiptLabels['errors'] | undefined
        setError(labels.errors[code && code in labels.errors ? code : 'failed'])
        return
      }
      if (input.current) input.current.value = ''
      router.refresh()
    } catch {
      setError(labels.errors.failed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-col gap-1">
        <h3 id={`${id}-title`} className="text-sm font-medium">
          {labels.title}
        </h3>
        <p className="text-xs text-muted-foreground">{labels.info}</p>
      </div>
      {receipt && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <a href={href} download className="font-medium underline-offset-4 hover:underline">
            <span className="sr-only">{labels.download} </span>
            {receipt.name}
          </a>
          <span className="text-xs text-muted-foreground">{receipt.size}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => send('DELETE')}
          >
            <Trash2Icon data-icon="inline-start" aria-hidden />
            {labels.remove}
          </Button>
        </div>
      )}
      {storage ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-file`}>{labels.file}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={input}
              id={`${id}-file`}
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp,image/heic,image/heif"
              className="max-w-72"
              disabled={busy}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                const file = input.current?.files?.[0]
                if (!file) {
                  setError(labels.errors.empty)
                  return
                }
                const body = new FormData()
                body.set('file', file)
                void send('POST', body)
              }}
            >
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <PaperclipIcon data-icon="inline-start" aria-hidden />
              )}
              {receipt ? labels.replace : labels.attach}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{labels.noStorage}</p>
      )}
      <p role="alert" className="text-sm text-error empty:hidden">
        {error}
      </p>
    </section>
  )
}
