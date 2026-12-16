'use client'

import { useEffect, useId, useMemo, useState, useTransition } from 'react'
import { type StatusPartsState, statusPartsAction } from '@/actions/monitors'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'
import { Spinner } from './ui/spinner'

export interface StatusPartsLabels {
  legend: string
  whole: string
  wholeHint: string
  some: string
  someHint: string
  search: string
  loading: string
  chosenNone: string
  chosenOne: string
  /** With {count}. */
  chosenMany: string
  noMatch: string
  /** A part chosen before that the page no longer lists. */
  gone: string
  states: Record<string, string>
}

type Part = { label: string; name: string; group: string | null; status: string }

/** Past this many parts, a search narrows the list. */
const SEARCH_FROM = 12
/** Most parts a monitor keeps. */
const MAX_PARTS = 50

/**
 * Which parts of a provider's status page the product uses: the whole page,
 * or only some ("Payments › API"). The list is read from the page itself when
 * "Only some parts" is chosen; each chosen part goes in a `statusPart` field.
 */
export function StatusParts({
  url,
  initial,
  labels,
}: {
  url: string
  initial: string[]
  labels: StatusPartsLabels
}) {
  const id = useId()
  const [mode, setMode] = useState<'whole' | 'some'>(initial.length > 0 ? 'some' : 'whole')
  const [chosen, setChosen] = useState<string[]>(initial)
  const [read, setRead] = useState<{ url: string; state: StatusPartsState } | null>(null)
  const [query, setQuery] = useState('')
  const [pending, startTransition] = useTransition()

  // The list is read once per address, when parts are wanted.
  useEffect(() => {
    if (mode !== 'some' || !url.trim() || read?.url === url) return
    // Waits for the address to stop changing while it is typed.
    const timer = setTimeout(() => {
      startTransition(async () => {
        const state = await statusPartsAction(url)
        setRead({ url, state })
      })
    }, 500)
    return () => clearTimeout(timer)
  }, [mode, url, read?.url])

  const current = read?.url === url ? read.state : null
  const parts: Part[] = current && 'parts' in current ? current.parts : []
  const error = current && 'error' in current ? current.error : null
  const listed = useMemo(() => new Set(parts.map((p) => p.label)), [parts])
  const gone = chosen.filter((label) => parts.length > 0 && !listed.has(label))
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase()
    return words ? parts.filter((p) => p.label.toLowerCase().includes(words)) : parts
  }, [parts, query])
  const toggle = (label: string, on: boolean) =>
    setChosen((current) =>
      on
        ? current.includes(label) || current.length >= MAX_PARTS
          ? current
          : [...current, label]
        : current.filter((value) => value !== label),
    )

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1.5 text-sm font-medium">{labels.legend}</legend>
      <RadioGroup
        value={mode}
        onValueChange={(value) => setMode(value === 'some' ? 'some' : 'whole')}
        className="gap-2"
      >
        <div className="flex items-start gap-2">
          <RadioGroupItem value="whole" id={`${id}-whole`} className="mt-0.5" />
          <Label htmlFor={`${id}-whole`} className="flex flex-col items-start gap-0.5">
            <span>{labels.whole}</span>
            <span className="text-xs font-normal text-muted-foreground">{labels.wholeHint}</span>
          </Label>
        </div>
        <div className="flex items-start gap-2">
          <RadioGroupItem value="some" id={`${id}-some`} className="mt-0.5" />
          <Label htmlFor={`${id}-some`} className="flex flex-col items-start gap-0.5">
            <span>{labels.some}</span>
            <span className="text-xs font-normal text-muted-foreground">{labels.someHint}</span>
          </Label>
        </div>
      </RadioGroup>

      {mode === 'some' && (
        <div className="flex flex-col gap-2 rounded-md border p-3">
          {pending || read?.url !== url ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner /> {labels.loading}
            </p>
          ) : error ? (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p aria-live="polite" className="text-sm text-muted-foreground">
                  {chosen.length === 0
                    ? labels.chosenNone
                    : chosen.length === 1
                      ? labels.chosenOne
                      : labels.chosenMany.replace('{count}', String(chosen.length))}
                </p>
                {parts.length > SEARCH_FROM && (
                  <Input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    aria-label={labels.search}
                    placeholder={labels.search}
                    className="h-8 w-56"
                  />
                )}
              </div>
              <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-1">
                {gone.map((label) => (
                  <li key={label} className="flex items-center gap-2">
                    <Checkbox
                      id={`${id}-gone-${label}`}
                      checked
                      onCheckedChange={(on) => toggle(label, on === true)}
                    />
                    <Label htmlFor={`${id}-gone-${label}`} className="font-normal">
                      {label} <span className="text-xs text-muted-foreground">({labels.gone})</span>
                    </Label>
                  </li>
                ))}
                {shown.map((part) => {
                  const box = `${id}-${part.label}`
                  return (
                    <li key={part.label} className="flex items-center gap-2">
                      <Checkbox
                        id={box}
                        checked={chosen.includes(part.label)}
                        onCheckedChange={(on) => toggle(part.label, on === true)}
                      />
                      <Label htmlFor={box} className="font-normal">
                        {part.group ? (
                          <span className="text-muted-foreground">{part.group} › </span>
                        ) : null}
                        {part.name}
                        {part.status !== 'operational' && (
                          <span className="ml-1 text-xs text-warn">
                            ({labels.states[part.status] ?? part.status})
                          </span>
                        )}
                      </Label>
                    </li>
                  )
                })}
                {shown.length === 0 && parts.length > 0 && (
                  <li className="text-sm text-muted-foreground">{labels.noMatch}</li>
                )}
              </ul>
            </>
          )}
        </div>
      )}

      {mode === 'some' &&
        chosen.map((label) => <input key={label} type="hidden" name="statusPart" value={label} />)}
    </fieldset>
  )
}
