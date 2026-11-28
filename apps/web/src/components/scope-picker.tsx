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
import { ChevronDownIcon } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import { InfoTip } from './info-tip'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'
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
  levels: Record<TokenLevel, string>
  delete: string
  deleteHint: string
  resources: Record<TokenResource, string>
}

const ON = 'data-[state=on]:border-brand data-[state=on]:text-brand'

/**
 * What a token or a connected app may touch: a preset, then item by item (no
 * access, read or write, and delete apart). Shared by the manual token and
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
    return (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{labels.resource}</TableHead>
            <TableHead>{labels.level}</TableHead>
            <TableHead>
              <span className="flex items-center gap-1">
                {labels.delete}
                <InfoTip label={labels.delete} title={labels.delete}>
                  {labels.deleteHint}
                </InfoTip>
              </span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {TOKEN_RESOURCES.map((resource) => {
            const level = scopes.levels[resource] ?? 'none'
            const id = `${uid}-${resource}`
            return (
              <TableRow key={resource}>
                <TableCell>
                  <label htmlFor={id} className="text-sm">
                    {labels.resources[resource]}
                  </label>
                </TableCell>
                <TableCell>
                  <NativeSelect
                    id={id}
                    size="sm"
                    value={level}
                    onChange={(event) => setLevel(resource, event.target.value as TokenLevel)}
                  >
                    {TOKEN_LEVELS.map((l) => (
                      <NativeSelectOption key={l} value={l}>
                        {labels.levels[l]}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </TableCell>
                <TableCell>
                  <Checkbox
                    checked={scopes.delete.includes(resource)}
                    disabled={level !== 'write'}
                    onCheckedChange={(on) => setDelete(resource, on === true)}
                    aria-label={`${labels.delete}: ${labels.resources[resource]}`}
                  />
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    )
  }
}
