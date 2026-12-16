'use client'

import { ArrowDownIcon, ArrowUpIcon, ChartColumnIcon, PencilIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState, useTransition } from 'react'
import { deleteChartAction, moveChartAction, saveChartAction } from '@/actions/charts'
import { useCanAct } from '@/components/can-act'
import { ActionForm } from './action-form'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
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
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/** What the chart dialog starts from: the page's event or metric, or a saved chart. */
export interface ChartValue {
  id?: string
  slug: string
  name: string
  source: 'event' | 'metric'
  subject: string
  measure: string
  property: string | null
  filters: { property: string; op: string; value: string }[]
  by: string | null
  display: 'line' | 'bar' | 'number'
  period: string
  onOverview: boolean
  onTv: boolean
}

const PERIODS = ['today', '24h', '7d', '30d', 'month'] as const
const DISPLAYS = ['line', 'bar', 'number'] as const

function Toggle({
  name,
  label,
  hint,
  checked,
}: {
  name: string
  label: string
  hint: string
  checked: boolean
}) {
  const id = useId()
  return (
    <div className="flex items-start gap-2">
      <Checkbox id={id} name={name} defaultChecked={checked} className="mt-0.5" />
      <label htmlFor={id} className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </label>
    </div>
  )
}

/**
 * "Save as chart" on an event or a metric, and "Edit" on a saved chart: a
 * name, what it measures, how it is drawn, its period, and whether it also
 * shows on the Overview and the TV. What it reads (the event or metric, its
 * filters and split) comes from the page it was saved on.
 */
function ChartDialogForm({
  chart,
  measures,
  properties,
  summary,
}: {
  chart: ChartValue
  /** The measures this event or metric offers, the first the default. */
  measures: string[]
  /** Properties seen on the event, offered for "sum of". */
  properties: string[]
  /** What it reads, in words: event, filters and split. */
  summary: string
}) {
  const t = useTranslations('charts')
  const [open, setOpen] = useState(false)
  const [measure, setMeasure] = useState(chart.measure)
  const [deleting, startTransition] = useTransition()
  const listId = useId()
  const editing = Boolean(chart.id)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {editing ? (
          <Button variant="ghost" size="icon-sm" aria-label={t('edit', { name: chart.name })}>
            <PencilIcon aria-hidden />
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <ChartColumnIcon data-icon="inline-start" aria-hidden />
            {t('saveAs')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? t('editTitle') : t('newTitle')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveChartAction} onDone={() => setOpen(false)}>
          {chart.id && <input type="hidden" name="id" value={chart.id} />}
          <input type="hidden" name="slug" value={chart.slug} />
          <input type="hidden" name="source" value={chart.source} />
          <input type="hidden" name="subject" value={chart.subject} />
          <input type="hidden" name="filters" value={JSON.stringify(chart.filters)} />
          <input type="hidden" name="by" value={chart.by ?? ''} />
          <p className="rounded-md bg-muted px-3 py-2 text-sm">
            <span className="text-muted-foreground">{t('reads')} </span>
            <span className="font-mono break-all">{summary}</span>
          </p>
          <Field label={t('name')}>
            <Input
              name="name"
              required
              maxLength={80}
              defaultValue={chart.name}
              placeholder={t('namePlaceholder')}
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            <Field
              label={t('measure')}
              className="min-w-40 flex-1"
              info={{
                label: t('measureInfoLabel'),
                title: t('measure'),
                body: t(`measureInfo.${chart.source}`),
              }}
            >
              <NativeSelect
                name="measure"
                value={measure}
                onChange={(e) => setMeasure(e.target.value)}
                className="w-full"
              >
                {measures.map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {t(`measures.${m}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {measure === 'sum' && (
              <Field label={t('property')} hint={t('propertyHint')} className="min-w-40 flex-1">
                <Input
                  name="property"
                  required
                  list={listId}
                  defaultValue={chart.property ?? ''}
                  placeholder="amount"
                  className="font-mono"
                />
              </Field>
            )}
            {measure === 'sum' && (
              <datalist id={listId}>
                {properties.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            )}
          </div>
          <div className="flex flex-wrap gap-3">
            <Field label={t('display')} className="min-w-32 flex-1">
              <NativeSelect name="display" defaultValue={chart.display} className="w-full">
                {DISPLAYS.map((d) => (
                  <NativeSelectOption key={d} value={d}>
                    {t(`displays.${d}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field
              label={t('period')}
              className="min-w-32 flex-1"
              info={{ label: t('periodInfoLabel'), title: t('period'), body: t('periodInfo') }}
            >
              <NativeSelect name="period" defaultValue={chart.period} className="w-full">
                {PERIODS.map((p) => (
                  <NativeSelectOption key={p} value={p}>
                    {t(`periods.${p}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <Toggle
            name="onOverview"
            label={t('onOverview')}
            hint={t('onOverviewHint')}
            checked={chart.onOverview}
          />
          <Toggle name="onTv" label={t('onTv')} hint={t('onTvHint')} checked={chart.onTv} />
          <div className="flex flex-wrap justify-end gap-2">
            {chart.id && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={deleting}
                onClick={() =>
                  startTransition(async () => {
                    const data = new FormData()
                    data.set('slug', chart.slug)
                    data.set('id', chart.id ?? '')
                    await deleteChartAction(data)
                    setOpen(false)
                  })
                }
              >
                {t('delete')}
              </Button>
            )}
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {t('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{editing ? t('save') : t('create')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** ChartDialog, only for people who may act: a viewer sees nothing here. */
export function ChartDialog(props: Parameters<typeof ChartDialogForm>[0]) {
  return useCanAct() ? <ChartDialogForm {...props} /> : null
}

/** Up and down arrows that move a saved chart in its product's list. */
export function MoveChart({
  slug,
  id,
  name,
  first,
  last,
}: {
  slug: string
  id: string
  name: string
  first: boolean
  last: boolean
}) {
  const t = useTranslations('charts')
  const [pending, startTransition] = useTransition()
  const canAct = useCanAct()
  if (!canAct || (first && last)) return null
  const move = (direction: 'up' | 'down') =>
    startTransition(async () => {
      const data = new FormData()
      data.set('slug', slug)
      data.set('id', id)
      data.set('direction', direction)
      await moveChartAction(data)
    })
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={pending || first}
        aria-label={t('moveUp', { name })}
        onClick={() => move('up')}
      >
        <ArrowUpIcon aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={pending || last}
        aria-label={t('moveDown', { name })}
        onClick={() => move('down')}
      >
        <ArrowDownIcon aria-hidden />
      </Button>
    </>
  )
}
