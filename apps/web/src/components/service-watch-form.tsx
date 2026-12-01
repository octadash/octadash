'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { saveServiceWatchAction } from '@/actions/alerts'
import { ActionForm } from './action-form'
import { Input } from './ui/input'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'

const MODES = ['auto', 'off', 'fixed'] as const
export type WatchMode = (typeof MODES)[number]

export interface ServiceWatchLabels {
  /** "How web is watched": names the toggle group for screen readers. */
  group: string
  modes: Record<WatchMode, string>
  /** What the chosen mode does, under the toggle. */
  hints: Record<WatchMode, string>
  minutes: string
  minutesUnit: string
  saved: string
}

/**
 * How "Service went quiet" watches one service: automatic, off or after fixed
 * minutes. Saves itself on each change, like the rule forms.
 */
export function ServiceWatchForm({
  slug,
  service,
  mode: initialMode,
  minutes,
  canEdit,
  labels,
  children,
}: {
  slug: string
  service: string
  mode: WatchMode
  minutes: number | null
  canEdit: boolean
  labels: ServiceWatchLabels
  /** The service's name and when it last sent, on the left of the row. */
  children?: React.ReactNode
}) {
  const [mode, setMode] = useState<WatchMode>(initialMode)
  const [changes, setChanges] = useState(0)
  const anchor = useRef<HTMLInputElement>(null)
  const uid = useId()

  useEffect(() => {
    if (changes > 0) anchor.current?.form?.requestSubmit()
  }, [changes])
  const changed = () => setChanges((n) => n + 1)

  return (
    <ActionForm
      action={saveServiceWatchAction}
      className="flex flex-col gap-2"
      doneMessage={labels.saved}
    >
      <input ref={anchor} type="hidden" name="slug" value={slug} />
      <input type="hidden" name="service" value={service} />
      <input type="hidden" name="mode" value={mode} />
      <fieldset disabled={!canEdit} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {children}
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={mode}
            aria-label={labels.group}
            disabled={!canEdit}
            onValueChange={(value) => {
              if (!value) return
              setMode(value as WatchMode)
              changed()
            }}
          >
            {MODES.map((option) => (
              <ToggleGroupItem
                key={option}
                value={option}
                className="px-2.5 data-[state=on]:bg-secondary data-[state=on]:font-semibold"
              >
                {labels.modes[option]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {mode === 'fixed' && (
            <span className="flex items-center gap-2">
              <label htmlFor={`${uid}-minutes`} className="sr-only">
                {labels.minutes}
              </label>
              <Input
                id={`${uid}-minutes`}
                aria-describedby={`${uid}-unit`}
                name="minutes"
                type="number"
                min={1}
                max={1440}
                defaultValue={minutes ?? 30}
                className="h-8 w-20"
                required
                onBlur={(event) => {
                  if (event.currentTarget.value !== event.currentTarget.defaultValue) changed()
                }}
              />
              <span id={`${uid}-unit`} className="text-muted-foreground">
                {labels.minutesUnit}
              </span>
            </span>
          )}
          <span className="text-muted-foreground">{labels.hints[mode]}</span>
        </div>
      </fieldset>
    </ActionForm>
  )
}
