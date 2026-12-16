'use client'

import { useState } from 'react'
import { domainProofAction } from '@/actions/security'
import { ActionForm } from './action-form'
import { CopyField } from './copy-field'
import { FormNotice } from './form-notice'
import { SubmitButton } from './submit-button'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'

export interface DomainRow {
  domain: string
  state: 'dns' | 'owner' | 'pending' | 'none'
  /** The TXT record, once proving started. */
  record: { name: string; value: string } | null
  /** "Proved 3 Dec", "Waiting since 2 Dec". */
  when: string
  /** The dialog's title: "Prove example.com is yours". */
  title: string
}

export interface DomainLabels {
  domain: string
  state: string
  actions: string
  states: Record<DomainRow['state'], string>
  prove: string
  details: string
  body: string
  name: string
  value: string
  copy: string
  copied: string
  check: string
  confirm: string
  confirmBody: string
  remove: string
  close: string
}

/** One form of the proof dialog: a step and its button. */
function Step({
  domain,
  path,
  step,
  label,
  variant,
}: {
  domain: string
  path: string
  step: 'start' | 'check' | 'confirm' | 'remove'
  label: string
  variant?: 'outline' | 'ghost'
}) {
  return (
    <ActionForm action={domainProofAction} className="flex flex-col gap-2">
      <input type="hidden" name="domain" value={domain} />
      <input type="hidden" name="step" value={step} />
      <input type="hidden" name="path" value={path} />
      <SubmitButton variant={variant}>{label}</SubmitButton>
      <FormNotice />
    </ActionForm>
  )
}

/** The dialog that shows a domain's TXT record and checks it. */
function ProofDialog({
  row,
  path,
  canConfirm,
  labels,
}: {
  row: DomainRow
  path: string
  canConfirm: boolean
  labels: DomainLabels
}) {
  const [open, setOpen] = useState(false)
  const proved = row.state === 'dns' || row.state === 'owner'
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={proved ? 'ghost' : 'outline'} size="sm">
          {proved ? labels.details : labels.prove}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{row.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        {row.record ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">{labels.name}</span>
              <CopyField
                value={row.record.name}
                label={labels.name}
                copyLabel={labels.copy}
                copiedLabel={labels.copied}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">{labels.value}</span>
              <CopyField
                value={row.record.value}
                label={labels.value}
                copyLabel={labels.copy}
                copiedLabel={labels.copied}
              />
            </div>
            <p className="text-sm text-muted-foreground" role="status">
              {labels.states[row.state]} · {row.when}
            </p>
            <Step domain={row.domain} path={path} step="check" label={labels.check} />
          </div>
        ) : (
          <Step domain={row.domain} path={path} step="start" label={labels.prove} />
        )}
        {canConfirm && row.state !== 'owner' && row.state !== 'dns' && (
          <div className="flex flex-col gap-2 border-t pt-3">
            <p className="text-sm text-muted-foreground">{labels.confirmBody}</p>
            <Step
              domain={row.domain}
              path={path}
              step="confirm"
              label={labels.confirm}
              variant="outline"
            />
          </div>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          {row.record ? (
            <Step
              domain={row.domain}
              path={path}
              step="remove"
              label={labels.remove}
              variant="ghost"
            />
          ) : (
            <span />
          )}
          <Button variant="outline" onClick={() => setOpen(false)}>
            {labels.close}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The domains the monitors use, with whether each is proved to be the organization's. */
export function DomainProofs({
  rows,
  path,
  canEdit,
  canConfirm,
  labels,
}: {
  rows: DomainRow[]
  path: string
  canEdit: boolean
  canConfirm: boolean
  labels: DomainLabels
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{labels.domain}</TableHead>
          <TableHead>{labels.state}</TableHead>
          {canEdit && (
            <TableHead>
              <span className="sr-only">{labels.actions}</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.domain}>
            <TableCell className="font-mono text-xs break-all">{row.domain}</TableCell>
            <TableCell>
              <span className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={row.state === 'dns' || row.state === 'owner' ? 'default' : 'outline'}
                >
                  {labels.states[row.state]}
                </Badge>
                {row.when && <span className="text-xs text-muted-foreground">{row.when}</span>}
              </span>
            </TableCell>
            {canEdit && (
              <TableCell className="text-right">
                <ProofDialog row={row} path={path} canConfirm={canConfirm} labels={labels} />
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
