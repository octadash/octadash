'use client'

import {
  cleanScopes,
  presetOf,
  TOKEN_LEVELS,
  TOKEN_PRESETS,
  TOKEN_RESOURCES,
  type TokenLevel,
  type TokenPreset,
  type TokenResource,
  type TokenScopes,
} from '@octadash/db/token-scopes'
import { cn } from 'cn'
import { ChevronDownIcon } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import { InfoTip } from './info-tip'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'

export interface ScopeLabels {
  access: string
  accessHint: string
  presets: Record<TokenPreset, string>
  /** One line on what each preset lets the assistant do. */
  presetHints: Record<TokenPreset, string>
  custom: string
  /** The button that opens the item-by-item table, where it starts closed. */
  adjust: string
  resource: string
  level: string
  /** The first line, which sets every item at once. */
  all: string
  levels: Record<TokenLevel, string>
  delete: string
  deleteHint: string
  resources: Record<TokenResource, string>
}

const ON = 'data-[state=on]:border-brand data-[state=on]:text-brand'
/** One line of the list: the item, a column per level, then delete. */
const ROW =
  'grid grid-cols-[minmax(0,1fr)_repeat(4,2.75rem)] items-center gap-x-1 border-b px-1 py-2 [overflow-wrap:anywhere] sm:px-2 sm:grid-cols-[minmax(0,1fr)_repeat(4,4.5rem)]'
const CELL = 'flex items-center justify-center text-center'

/**
 * What a token or a connected app may touch: a preset, then item by item (no
 * access, read or write, and delete apart), with a first line that sets every
 * item at once. Shared by the manual token and
 * the screen where a person approves an AI app.
 */
export function ScopePicker({
  scopes,
  onChange,
  labels,
  collapsed = false,
}: {
  scopes: TokenScopes
  onChange: (scopes: TokenScopes) => void
  labels: ScopeLabels
  /** The table hides behind "Adjust item by item": the approval screen stays short. */
  collapsed?: boolean
}) {
  const uid = useId()
  const preset = presetOf(scopes)
  const [open, setOpen] = useState(!collapsed)
  const setLevel = (resource: TokenResource, level: TokenLevel) =>
    onChange(cleanScopes({ ...scopes, levels: { ...scopes.levels, [resource]: level } }))
  const setAll = (level: TokenLevel) =>
    onChange(
      cleanScopes({
        ...scopes,
        levels: Object.fromEntries(TOKEN_RESOURCES.map((r) => [r, level])),
      }),
    )
  const setDelete = (resource: TokenResource, on: boolean) =>
    onChange(
      cleanScopes({
        ...scopes,
        delete: on ? [...scopes.delete, resource] : scopes.delete.filter((r) => r !== resource),
      }),
    )

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-sm font-medium">{labels.access}</legend>
      <p className="text-xs text-muted-foreground">{labels.accessHint}</p>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={preset ?? ''}
        onValueChange={(value) =>
          value && onChange(cleanScopes(TOKEN_PRESETS[value as TokenPreset]))
        }
        aria-label={labels.access}
      >
        {(Object.keys(TOKEN_PRESETS) as TokenPreset[]).map((p) => (
          <ToggleGroupItem key={p} className={ON} value={p}>
            {labels.presets[p]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {preset ? labels.presetHints[preset] : labels.custom}
      </p>
      {collapsed ? (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="group -ml-2">
              {labels.adjust}
              <ChevronDownIcon
                className="transition-transform group-data-[state=open]:rotate-180"
                aria-hidden
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2">{table()}</CollapsibleContent>
        </Collapsible>
      ) : (
        table()
      )}
    </fieldset>
  )

  function table(): ReactNode {
    const writable = TOKEN_RESOURCES.filter((r) => scopes.levels[r] === 'write')
    const levelOf = (r: TokenResource) => scopes.levels[r] ?? 'none'
    const shared = TOKEN_RESOURCES.every((r) => levelOf(r) === levelOf(TOKEN_RESOURCES[0]))
      ? levelOf(TOKEN_RESOURCES[0])
      : ''
    const deleting = writable.filter((r) => scopes.delete.includes(r)).length
    const allLabel = `${uid}-all`
    return (
      <div className="text-sm">
        <div
          className={cn(ROW, 'text-xs font-medium text-muted-foreground [overflow-wrap:normal]')}
        >
          <span>{labels.resource}</span>
          {TOKEN_LEVELS.map((l) => (
            <span key={l} className={CELL}>
              {labels.levels[l]}
            </span>
          ))}
          <span className={cn(CELL, 'flex-wrap gap-x-1')}>
            {labels.delete}
            <InfoTip label={labels.delete} title={labels.delete}>
              {labels.deleteHint}
            </InfoTip>
          </span>
        </div>
        <div className={cn(ROW, 'bg-muted/40 font-medium')}>
          <span id={allLabel}>{labels.all}</span>
          <RadioGroup
            className="contents"
            value={shared}
            onValueChange={(value) => setAll(value as TokenLevel)}
            aria-labelledby={allLabel}
          >
            {TOKEN_LEVELS.map((l) => (
              <span key={l} className={CELL}>
                <RadioGroupItem value={l} aria-label={labels.levels[l]} />
              </span>
            ))}
          </RadioGroup>
          <span className={CELL}>
            <Checkbox
              checked={
                deleting === 0 ? false : deleting === writable.length ? true : 'indeterminate'
              }
              disabled={writable.length === 0}
              onCheckedChange={(on) =>
                onChange(cleanScopes({ ...scopes, delete: on === true ? writable : [] }))
              }
              aria-label={`${labels.delete}: ${labels.all}`}
            />
          </span>
        </div>
        {TOKEN_RESOURCES.map((resource) => {
          const level = levelOf(resource)
          const id = `${uid}-${resource}`
          return (
            <div key={resource} className={ROW}>
              <span id={id}>{labels.resources[resource]}</span>
              <RadioGroup
                className="contents"
                value={level}
                onValueChange={(value) => setLevel(resource, value as TokenLevel)}
                aria-labelledby={id}
              >
                {TOKEN_LEVELS.map((l) => (
                  <span key={l} className={CELL}>
                    <RadioGroupItem value={l} aria-label={labels.levels[l]} />
                  </span>
                ))}
              </RadioGroup>
              <span className={CELL}>
                <Checkbox
                  checked={scopes.delete.includes(resource)}
                  disabled={level !== 'write'}
                  onCheckedChange={(on) => setDelete(resource, on === true)}
                  aria-label={`${labels.delete}: ${labels.resources[resource]}`}
                />
              </span>
            </div>
          )
        })}
      </div>
    )
  }
}
