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
import { Label } from './ui/label'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'

type Problem = {
  kind: string
  file?: string
  column?: string
  line?: number
  since?: string
  firstDay?: string
  lastDay?: string
  message?: string
}

const TOOLS = ['plausible', 'umami', 'google-analytics'] as const
type Tool = (typeof TOOLS)[number]
const TOOL_KEY = { plausible: 'plausible', umami: 'umami', 'google-analytics': 'ga' } as const

/**
 * "Import history" on Set up Traffic, for one product: a Plausible export
 * (the zip it sends, or its CSV files), Umami's raw events, or a Google
 * Analytics 4 property read with a service account key, all read on the
 * server. The key is sent once and not kept.
 */
export function TrafficImportDialog({ slug }: { slug: string }) {
  const t = useTranslations('trafficSetup.history')
  const format = useFormatter()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const [tool, setTool] = useState<Tool>('plausible')
  const key = TOOL_KEY[tool]

  const day = (value?: string) =>
    value ? format.dateTime(new Date(`${value}T12:00:00Z`), { dateStyle: 'medium' }) : ''
  const explain = (problem: Problem) => {
    switch (problem.kind) {
      case 'file':
        return t('errors.file', { file: problem.file ?? '' })
      case 'columns':
        return t(tool === 'umami' ? 'errors.umamiColumns' : 'errors.columns', {
          file: problem.file ?? '',
          column: problem.column ?? '',
        })
      case 'line':
        if (tool === 'umami')
          return t('errors.umamiLine', { file: problem.file ?? '', line: problem.line ?? 0 })
        return t('errors.line', { file: problem.file ?? '', line: problem.line ?? 0 })
      case 'property':
        return t('errors.property')
      case 'key':
        return t('errors.key')
      case 'google':
        return t('errors.google', { message: problem.message ?? '' })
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
        if (!next) {
          setError(null)
          setTool('plausible')
        }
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
          <DialogDescription>{t('lead')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            submit(event.currentTarget)
          }}
        >
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="tool" value={tool} />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{t('tool')}</legend>
            <RadioGroup
              value={tool}
              onValueChange={(value) => {
                setTool(
                  (TOOLS as readonly string[]).includes(value) ? (value as Tool) : 'plausible',
                )
                setError(null)
              }}
              className="flex flex-wrap gap-4"
            >
              {TOOLS.map((item) => (
                <div key={item} className="flex items-center gap-2">
                  <RadioGroupItem id={`import-${item}`} value={item} />
                  <Label htmlFor={`import-${item}`} className="font-normal">
                    {t(`tools.${TOOL_KEY[item]}`)}
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>
          <p className="text-sm text-muted-foreground">{t(`how.${key}`)}</p>
          {tool === 'google-analytics' ? (
            <>
              <Field label={t('property')} hint={t('propertyHint')}>
                <Input name="property" inputMode="numeric" autoComplete="off" required />
              </Field>
              <Field
                label={t('key')}
                hint={t('keyHint')}
                info={{ label: t('keyInfoLabel'), body: t('keyInfo') }}
              >
                <Input name="keyFile" type="file" accept=".json,application/json" required />
              </Field>
              <Field label={t('since')} hint={t('sinceHint')}>
                <Input name="since" type="date" />
              </Field>
            </>
          ) : (
            <Field
              label={t('file')}
              hint={t(`fileHint.${key}`)}
              info={{ label: t('fileInfoLabel'), body: t(`fileInfo.${key}`) }}
            >
              <Input
                key={tool}
                name="file"
                type="file"
                accept={tool === 'umami' ? '.csv,.gz,.zip,text/csv' : '.zip,.csv,text/csv'}
                multiple
                required
              />
            </Field>
          )}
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
