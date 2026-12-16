'use client'

import { useId } from 'react'
import { setSubdomainsAction } from '@/actions/security'
import { ActionForm } from './action-form'
import { FormNotice } from './form-notice'
import { SubmitButton } from './submit-button'
import { Badge } from './ui/badge'
import { Checkbox } from './ui/checkbox'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'

export interface SubdomainRow {
  id: string
  host: string
  /** The product's name, or what it is: "Not assigned", "Set aside". */
  owner: string
  isNew: boolean
  firstSeen: string
}

/**
 * Subdomains with a box each, and one choice for the ticked ones: a product,
 * set aside, or back to not assigned. Twenty names or a thousand, one form.
 * Without `canEdit` it is a plain list.
 */
export function SubdomainList({
  rows,
  products,
  path,
  canEdit,
  showOwner,
  labels,
  action = setSubdomainsAction,
}: {
  /** What applies the choice; repositories use the same list. */
  action?: typeof setSubdomainsAction
  rows: SubdomainRow[]
  products: { id: string; name: string }[]
  path: string
  canEdit: boolean
  showOwner: boolean
  labels: {
    host: string
    owner: string
    firstSeen: string
    isNew: string
    pick: string
    target: string
    choose: string
    ignore: string
    none: string
    apply: string
    done: string
  }
}) {
  const targetId = useId()
  const table = (
    <Table>
      <TableHeader>
        <TableRow>
          {canEdit && (
            <TableHead className="w-8">
              <span className="sr-only">{labels.pick}</span>
            </TableHead>
          )}
          <TableHead>{labels.host}</TableHead>
          {showOwner && <TableHead>{labels.owner}</TableHead>}
          <TableHead>{labels.firstSeen}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            {canEdit && (
              <TableCell>
                <Checkbox name="ids" value={row.id} id={`sub-${row.id}`} />
              </TableCell>
            )}
            <TableCell>
              <span className="flex flex-wrap items-center gap-2">
                <label htmlFor={`sub-${row.id}`} className="font-mono text-xs break-all">
                  {row.host}
                </label>
                {row.isNew && <Badge variant="outline">{labels.isNew}</Badge>}
              </span>
            </TableCell>
            {showOwner && <TableCell className="text-sm">{row.owner}</TableCell>}
            <TableCell className="text-sm text-muted-foreground">{row.firstSeen}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
  if (!canEdit) return table
  return (
    <ActionForm action={action} className="flex flex-col gap-3" doneMessage={labels.done}>
      <input type="hidden" name="path" value={path} />
      {table}
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={targetId}>{labels.target}</Label>
          <NativeSelect id={targetId} name="target" defaultValue="">
            <NativeSelectOption value="" disabled>
              {labels.choose}
            </NativeSelectOption>
            {products.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
            <NativeSelectOption value="ignore">{labels.ignore}</NativeSelectOption>
            <NativeSelectOption value="none">{labels.none}</NativeSelectOption>
          </NativeSelect>
        </div>
        <SubmitButton>{labels.apply}</SubmitButton>
      </div>
      <FormNotice />
    </ActionForm>
  )
}
