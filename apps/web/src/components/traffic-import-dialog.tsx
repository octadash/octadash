'use client'

import { HistoryIcon } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useFormatter, useTranslations } from 'next-intl'
import { useState, useTransition } from 'react'
import { Field } from './field'
import { Button } from './ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'
import { Input } from './ui/input'

type Problem = {
  kind: string
  file?: string
  column?: string
  line?: number
  since?: string
  firstDay?: string
  lastDay?: string
}

/**
 * "Import history" on Set up Traffic: a Plausible export (the zip it sends,
 * or its CSV files) for one product, read on the server.
 */
export function TrafficImportDialog({ slug }: { slug: string }) {
  const t = useTranslations('trafficSetup.history')
  const format = useFormatter()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const day = (value?: string) =>
    value ? format.dateTime(new Date(`${value}T12:00:00Z`), { dateStyle: 'medium' }) : ''
  const explain = (problem: Problem) => {
    switch (problem.kind) {
      case 'file':
        return t('errors.file', { file: problem.file ?? '' })
      case 'columns':
        return t('errors.columns', { file: problem.file ?? '', column: problem.column ?? '' })
      case 'line':
        return t('errors.line', { file: problem.file ?? '', line: problem.line ?? 0 })
      case 'visitors':
        return t('errors.visitors')
      case 'too_many':
        return t('errors.tooMany')
      case 'too_big':
        return t('errors.tooBig')
      case 'zip':
        return t('errors.zip')
      case 'measured':
        return t('errors.measured', { since: day(problem.since) })
      case 'overlap':
        return t('errors.overlap', { from: day(problem.firstDay), to: day(problem.lastDay) })
      default:
        return t('errors.empty')
    }
  }

  function submit(form: HTMLFormElement) {
    setError(null)
    start(async () => {
      const response = await fetch('/api/traffic/import', {
        method: 'POST',
        body: new FormData(form),
      }).catch(() => null)
      const body = (await response?.json().catch(() => null)) as {
        problem?: Problem
      } | null
      if (!response?.ok) {
        setError(body?.problem ? explain(body.problem) : t('errors.failed'))
        return
      }
      setOpen(false)
      router.refresh()
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setError(null)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <HistoryIcon data-icon="inline-start" aria-hidden />
          {t('button')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('body')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            submit(event.currentTarget)
          }}
        >
          <input type="hidden" name="slug" value={slug} />
          <Field
            label={t('file')}
            hint={t('fileHint')}
            info={{ label: t('fileInfoLabel'), body: t('fileInfo') }}
          >
            <Input name="file" type="file" accept=".zip,.csv,text/csv" multiple required />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {t('cancel')}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {pending ? t('importing') : t('submit')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
