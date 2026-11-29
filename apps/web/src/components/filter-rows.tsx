'use client'

import { PlusIcon, Trash2Icon } from 'lucide-react'
import { useId } from 'react'
import { type EventFilter, FILTER_OPS, OPS_WITH_VALUE } from '@/lib/event-alerts'
import { InfoTip } from './info-tip'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

export interface FilterRowsLabels {
  legend: string
  info: string
  infoLabel: string
  none: string
  property: (n: number) => string
  propertyPlaceholder: string
  op: (n: number) => string
  value: (n: number) => string
  remove: (n: number) => string
  add: string
  ops: (op: EventFilter['op']) => string
}

/**
 * Conditions of an alert, one row each: a key, how it compares and a value
 * (none for exists and missing). All must be true. Up to 10.
 */
export function FilterRows({
  filters,
  onChange,
  labels,
  keys = [],
}: {
  filters: EventFilter[]
  onChange: (next: EventFilter[]) => void
  labels: FilterRowsLabels
  /** Keys seen in the data, offered as the person types. */
  keys?: string[]
}) {
  const change = (i: number, patch: Partial<EventFilter>) =>
    onChange(filters.map((item, j) => (j === i ? { ...item, ...patch } : item)))
  const id = useId()
  const listId = keys.length > 0 ? `${id}-keys` : undefined
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="flex items-center gap-1 pb-1.5 text-sm leading-none font-medium">
        {labels.legend}
        <InfoTip label={labels.infoLabel} title={labels.legend}>
          {labels.info}
        </InfoTip>
      </legend>
      {listId && (
        <datalist id={listId}>
          {keys.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
      )}
      {filters.length === 0 && <p className="text-xs text-muted-foreground">{labels.none}</p>}
      {filters.map((filter, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
          key={i}
          className="flex flex-wrap items-center gap-2"
        >
          <Input
            aria-label={labels.property(i + 1)}
            value={filter.property}
            onChange={(e) => change(i, { property: e.target.value })}
            placeholder={labels.propertyPlaceholder}
            list={listId}
            maxLength={200}
            className="w-36 font-mono"
          />
          <NativeSelect
            aria-label={labels.op(i + 1)}
            value={filter.op}
            onChange={(e) => change(i, { op: e.target.value as EventFilter['op'] })}
          >
            {FILTER_OPS.map((op) => (
              <NativeSelectOption key={op} value={op}>
                {labels.ops(op)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {OPS_WITH_VALUE.has(filter.op) && (
            <Input
              aria-label={labels.value(i + 1)}
              value={filter.value}
              onChange={(e) => change(i, { value: e.target.value })}
              inputMode={filter.op === 'gt' || filter.op === 'lt' ? 'decimal' : undefined}
              maxLength={500}
              className="w-32 flex-1"
            />
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={labels.remove(i + 1)}
            onClick={() => onChange(filters.filter((_, j) => j !== i))}
          >
            <Trash2Icon aria-hidden />
          </Button>
        </div>
      ))}
      {filters.length < 10 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-fit"
          onClick={() => onChange([...filters, { property: '', op: 'is', value: '' }])}
        >
          <PlusIcon data-icon="inline-start" aria-hidden />
          {labels.add}
        </Button>
      )}
    </fieldset>
  )
}
