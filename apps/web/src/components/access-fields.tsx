'use client'

import { useId, useState } from 'react'
import { Checkbox } from './ui/checkbox'
import { Label } from './ui/label'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'

export interface AccessChoice {
  /** `null`: every product, the ones created later too. */
  projectIds: string[] | null
  groupIds: string[]
}

export interface AccessLabels {
  legend: string
  all: string
  some: string
  groups: string
  products: string
  groupCount: { one: string; other: string }
  none: string
}

/**
 * Which products a member or a viewer sees: every product, or only the
 * products and groups ticked. Sent with the form as `access` ("all" or
 * "some"), `project` and `group`, one value per tick.
 */
export function AccessFields({
  products,
  groups,
  value,
  labels,
}: {
  products: { id: string; name: string }[]
  groups: { id: string; name: string; count: number }[]
  value: AccessChoice
  labels: AccessLabels
}) {
  const base = useId()
  const [mode, setMode] = useState<'all' | 'some'>(value.projectIds === null ? 'all' : 'some')
  const [picked, setPicked] = useState(
    () => new Set([...(value.projectIds ?? []), ...value.groupIds]),
  )
  const toggle = (id: string, on: boolean) =>
    setPicked((now) => {
      const next = new Set(now)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const count = (n: number) =>
    (n === 1 ? labels.groupCount.one : labels.groupCount.other).replace('#', String(n))

  const list = (
    title: string,
    kind: 'group' | 'project',
    items: { id: string; name: string; count?: number }[],
  ) =>
    items.length > 0 && (
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-xs font-medium text-muted-foreground">{title}</legend>
        {items.map((item) => (
          <div key={item.id} className="flex items-center gap-2">
            <Checkbox
              id={`${base}-${item.id}`}
              name={kind}
              value={item.id}
              checked={picked.has(item.id)}
              onCheckedChange={(on) => toggle(item.id, on === true)}
            />
            <Label htmlFor={`${base}-${item.id}`} className="font-normal">
              {item.name}
              {item.count !== undefined && (
                <span className="text-muted-foreground"> · {count(item.count)}</span>
              )}
            </Label>
          </div>
        ))}
      </fieldset>
    )

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-sm font-medium">{labels.legend}</legend>
      <input type="hidden" name="access" value={mode} />
      <RadioGroup value={mode} onValueChange={(v) => setMode(v === 'some' ? 'some' : 'all')}>
        <div className="flex items-center gap-2">
          <RadioGroupItem id={`${base}-all`} value="all" />
          <Label htmlFor={`${base}-all`} className="font-normal">
            {labels.all}
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem id={`${base}-some`} value="some" />
          <Label htmlFor={`${base}-some`} className="font-normal">
            {labels.some}
          </Label>
        </div>
      </RadioGroup>
      {mode === 'some' && (
        <div className="ml-6 flex max-h-64 flex-col gap-4 overflow-y-auto rounded-lg border border-border p-3">
          {products.length === 0 && groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.none}</p>
          ) : (
            <>
              {list(labels.groups, 'group', groups)}
              {list(labels.products, 'project', products)}
            </>
          )}
        </div>
      )}
    </fieldset>
  )
}
