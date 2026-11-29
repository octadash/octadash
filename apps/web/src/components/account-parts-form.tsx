'use client'

import { useTranslations } from 'next-intl'
import { useId, useMemo, useState } from 'react'
import { saveAccountPartsAction } from '@/actions/accounts'
import { cn } from '@/lib/utils'
import { ActionForm } from './action-form'
import { Option } from './choice'
import { InfoTip } from './info-tip'
import { SubmitButton } from './submit-button'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'

type Split = 'equal' | 'traffic' | 'percent'

export interface PartsRow {
  id: string
  name: string
  parent: string | null
  /** This month, already formatted: "US$ 12,48". Empty for nothing spent. */
  spend: string
  owner: string | null
  gone: boolean
  suggestion: string | null
}

/**
 * An account's parts, every row at once: which product takes each of the
 * provider's projects or keys, and who shares what no product takes. A key
 * with no product of its own follows its project, said in the row.
 */
export function AccountPartsForm({
  connectionId,
  rows,
  products,
  restProducts,
  split: initialSplit,
  rest: restAmount,
  tagName,
  bill,
}: {
  connectionId: string
  rows: PartsRow[]
  products: { id: string; name: string }[]
  restProducts: { projectId: string; percent: number | null }[]
  split: Split
  /** This month's spend no product takes, formatted; empty when none. */
  rest: string
  /** "OpenAI project or key"; null for a fixed bill, which has no rows. */
  tagName: string | null
  /** A fixed bill: everything is shared, so the rest is the whole bill. */
  bill: boolean
}) {
  const t = useTranslations('accounts.parts')
  const id = useId()
  const [owners, setOwners] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.map((r) => [r.id, r.owner ?? ''])),
  )
  const [query, setQuery] = useState('')
  const [onlyFree, setOnlyFree] = useState(false)
  const [sharing, setSharing] = useState<string[]>(restProducts.map((r) => r.projectId))
  const [shareRest, setShareRest] = useState(bill || restProducts.length > 0)
  const [split, setSplit] = useState<Split>(initialSplit)
  const nameOf = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products])
  const percentOf = new Map(restProducts.map((r) => [r.projectId, r.percent]))

  /** The product a row goes to now: its own, or its project's. */
  const effective = (row: PartsRow) =>
    owners[row.id] || (row.parent ? owners[row.parent] || '' : '')
  const free = rows.filter((r) => !effective(r))
  const needle = query.trim().toLowerCase()
  const shown = (row: PartsRow) =>
    (!needle || row.name.toLowerCase().includes(needle) || row.id.toLowerCase().includes(needle)) &&
    (!onlyFree || !effective(row))

  return (
    <ActionForm
      action={saveAccountPartsAction}
      doneMessage={t('saved')}
      className="flex flex-col gap-6"
    >
      <input type="hidden" name="connection" value={connectionId} />
      {tagName !== null && (
        <section aria-labelledby={`${id}-rows`} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-col gap-1">
              <h2 id={`${id}-rows`} className="flex items-center gap-1 font-semibold">
                {t('title')}
                <InfoTip label={t('infoLabel')} title={t('title')}>
                  {t('info', { tag: tagName })}
                </InfoTip>
              </h2>
              <p className="text-sm text-muted-foreground">
                {rows.length === 0
                  ? t('none')
                  : t('count', { count: rows.length, free: free.length })}
              </p>
            </div>
            {rows.length > 8 && (
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  type="search"
                  aria-label={t('search')}
                  placeholder={t('search')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="w-56"
                />
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={`${id}-free`}
                    checked={onlyFree}
                    onCheckedChange={(on) => setOnlyFree(on === true)}
                  />
                  <Label htmlFor={`${id}-free`} className="font-normal">
                    {t('onlyFree')}
                  </Label>
                </div>
              </div>
            )}
          </div>
          {rows.length > 0 && (
            <div className="rounded-xl border border-border bg-card">
              <Table scrollLabel={t('title')}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tagName.charAt(0).toUpperCase() + tagName.slice(1)}</TableHead>
                    <TableHead className="text-right">{t('spend')}</TableHead>
                    <TableHead>{t('product')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => {
                    const value = owners[row.id] ?? ''
                    const parentOwner = row.parent ? owners[row.parent] || '' : ''
                    const selectId = `${id}-o-${row.id}`
                    return (
                      <TableRow key={row.id} hidden={!shown(row)}>
                        <TableCell className={cn('align-top', row.parent && 'pl-8')}>
                          <label htmlFor={selectId} className="flex flex-col gap-0.5">
                            <span className="flex flex-wrap items-center gap-2 font-medium">
                              {row.name}
                              {row.gone && <Badge variant="secondary">{t('gone')}</Badge>}
                            </span>
                            {row.name !== row.id && (
                              <span className="font-mono text-xs break-all text-muted-foreground">
                                {row.id}
                              </span>
                            )}
                          </label>
                        </TableCell>
                        <TableCell className="text-right align-top whitespace-nowrap tabular-nums">
                          {row.spend || <span className="text-muted-foreground">–</span>}
                        </TableCell>
                        <TableCell className="align-top">
                          <div className="flex flex-col gap-1">
                            <NativeSelect
                              id={selectId}
                              name={`owner:${row.id}`}
                              value={value}
                              onChange={(e) =>
                                setOwners((o) => ({ ...o, [row.id]: e.target.value }))
                              }
                              className="min-w-48"
                            >
                              <NativeSelectOption value="">
                                {row.parent
                                  ? parentOwner
                                    ? t('follows', { product: nameOf.get(parentOwner) ?? '' })
                                    : t('followsNone')
                                  : t('noProduct')}
                              </NativeSelectOption>
                              {products.map((p) => (
                                <NativeSelectOption key={p.id} value={p.id}>
                                  {p.name}
                                </NativeSelectOption>
                              ))}
                            </NativeSelect>
                            {!value && !parentOwner && row.suggestion && (
                              <Button
                                type="button"
                                variant="link"
                                size="sm"
                                className="h-auto self-start p-0 text-xs"
                                onClick={() =>
                                  setOwners((o) => ({ ...o, [row.id]: row.suggestion ?? '' }))
                                }
                              >
                                {t('suggest', { product: nameOf.get(row.suggestion) ?? '' })}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      )}

      <section aria-labelledby={`${id}-rest`} className="flex flex-col gap-3">
        <h2 id={`${id}-rest`} className="flex items-center gap-1 font-semibold">
          {bill ? t('billTitle') : t('restTitle')}
          <InfoTip label={t('restInfoLabel')} title={bill ? t('billTitle') : t('restTitle')}>
            {bill ? t('billInfo') : t('restInfo')}
          </InfoTip>
        </h2>
        {!bill && (
          <>
            <p className="text-sm text-muted-foreground">
              {restAmount ? t('restAmount', { amount: restAmount }) : t('restNothing')}
            </p>
            <fieldset className="flex flex-wrap gap-2">
              <legend className="sr-only">{t('restTitle')}</legend>
              <Option name="restMode" checked={!shareRest} onChange={() => setShareRest(false)}>
                {t('restNowhere')}
              </Option>
              <Option name="restMode" checked={shareRest} onChange={() => setShareRest(true)}>
                {t('restShare')}
              </Option>
            </fieldset>
          </>
        )}
        {shareRest && (
          <div className="flex flex-col gap-4 rounded-xl border border-border p-4">
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">{t('who')}</legend>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {products.map((p) => (
                  <div key={p.id} className="flex items-center gap-2">
                    <Checkbox
                      id={`${id}-r-${p.id}`}
                      name="rest"
                      value={p.id}
                      checked={sharing.includes(p.id)}
                      onCheckedChange={(on) =>
                        setSharing((list) =>
                          on ? [...list, p.id] : list.filter((v) => v !== p.id),
                        )
                      }
                    />
                    <Label htmlFor={`${id}-r-${p.id}`} className="font-normal">
                      {p.name}
                    </Label>
                  </div>
                ))}
              </div>
            </fieldset>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">{t('how')}</legend>
              <div className="flex flex-wrap gap-2">
                {(['equal', 'traffic', 'percent'] as const).map((mode) => (
                  <Option
                    key={mode}
                    name="split"
                    value={mode}
                    checked={split === mode}
                    onChange={() => setSplit(mode)}
                  >
                    {t(`splits.${mode}`)}
                  </Option>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{t(`splitsBody.${split}`)}</p>
            </fieldset>
            {split === 'percent' && sharing.length > 0 && (
              <div className="flex flex-wrap gap-3">
                {sharing.map((pid) => (
                  <div key={pid} className="flex flex-col gap-1.5">
                    <Label htmlFor={`${id}-p-${pid}`}>{nameOf.get(pid)}</Label>
                    <Input
                      id={`${id}-p-${pid}`}
                      name={`percent:${pid}`}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100}
                      step="any"
                      defaultValue={percentOf.get(pid) ?? ''}
                      className="w-24 tabular-nums"
                      aria-describedby={`${id}-p-hint`}
                    />
                  </div>
                ))}
                <p id={`${id}-p-hint`} className="w-full text-xs text-muted-foreground">
                  {t('percentHint')}
                </p>
              </div>
            )}
          </div>
        )}
        {!shareRest && <input type="hidden" name="split" value={split} />}
      </section>

      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">{t('fromToday')}</p>
        <SubmitButton className="self-start">{t('save')}</SubmitButton>
      </div>
    </ActionForm>
  )
}
