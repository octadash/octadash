'use client'

import { PencilIcon, PlusIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState, useTransition } from 'react'
import { deleteMetricAlertAction, saveMetricAlertAction } from '@/actions/metric-alerts'
import { ALERT_WINDOWS, type EventFilter } from '@/lib/event-alerts'
import { METRIC_AGGS, type MetricAlertFormValue } from '@/lib/metric-alerts'
import { ActionForm } from './action-form'
import { Field } from './field'
import { FilterRows } from './filter-rows'
import { SubmitButton } from './submit-button'
import { Button } from './ui/button'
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
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Switch } from './ui/switch'

/**
 * "New alert" and "Edit" for a metric alert: a metric, conditions on its
 * attributes, how it is read over the window, an optional split (one
 * emergency per queue or host), above or below a number, the products and
 * the level.
 */
export function MetricAlertDialog({
  slug,
  product,
  metrics,
  keys,
  current,
  alert,
}: {
  slug: string
  product: string
  /** Metrics this product sent in the period, offered as the person types. */
  metrics: string[]
  /** Attribute keys those metrics carry. */
  keys: string[]
  /** The metric on screen, for a new alert. */
  current?: string
  alert?: MetricAlertFormValue
}) {
  const t = useTranslations('metricsArea')
  const f = useTranslations('metricsArea.form')
  const id = useId()
  const [open, setOpen] = useState(false)
  const [filters, setFilters] = useState<EventFilter[]>(alert?.filters ?? [])
  const [deleting, startTransition] = useTransition()
  const reset = (next: boolean) => {
    setOpen(next)
    if (next) setFilters(alert?.filters ?? [])
  }
  const windowLabel = (minutes: number) =>
    minutes < 60 ? t('minutes', { count: minutes }) : t('hours', { count: minutes / 60 })

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        {alert ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('alerts.edit', { name: alert.name })}
          >
            <PencilIcon aria-hidden />
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('alerts.new')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{alert ? f('editTitle') : f('title')}</DialogTitle>
          <DialogDescription>{f('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveMetricAlertAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="slug" value={slug} />
          {alert && <input type="hidden" name="id" value={alert.id} />}
          <input type="hidden" name="filters" value={JSON.stringify(filters)} />
          <Field label={f('name')}>
            <Input
              name="name"
              required
              maxLength={80}
              defaultValue={alert?.name}
              placeholder={f('namePlaceholder')}
            />
          </Field>
          <Field
            label={f('metric')}
            info={{ label: f('infoLabel'), title: f('metric'), body: f('metricInfo') }}
          >
            <Input
              name="metric"
              required
              maxLength={200}
              list={`${id}-metrics`}
              defaultValue={alert?.metric ?? current}
              placeholder={f('metricPlaceholder')}
              className="font-mono"
            />
          </Field>
          <datalist id={`${id}-metrics`}>
            {metrics.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <FilterRows
            filters={filters}
            onChange={setFilters}
            keys={['service', ...keys]}
            labels={{
              legend: f('filters'),
              info: f('filtersInfo'),
              infoLabel: f('infoLabel'),
              none: f('noFilters'),
              property: (n) => f('key', { n }),
              propertyPlaceholder: f('keyPlaceholder'),
              op: (n) => f('op', { n }),
              value: (n) => f('value', { n }),
              remove: (n) => f('removeFilter', { n }),
              add: f('addFilter'),
              ops: (op) => t(`ops.${op}`),
            }}
          />
          <Field
            label={f('agg')}
            info={{ label: f('infoLabel'), title: f('agg'), body: f('aggInfo') }}
          >
            <NativeSelect name="agg" defaultValue={alert?.agg ?? 'avg'}>
              {METRIC_AGGS.map((a) => (
                <NativeSelectOption key={a} value={a}>
                  {t(`aggs.${a}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field
            label={f('groupBy')}
            info={{ label: f('infoLabel'), title: f('groupBy'), body: f('groupByInfo') }}
          >
            <Input
              name="groupBy"
              maxLength={200}
              list={`${id}-keys`}
              defaultValue={alert?.groupBy}
              placeholder={f('groupByPlaceholder')}
              className="font-mono"
            />
          </Field>
          <datalist id={`${id}-keys`}>
            {['service', ...keys].map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
          <div className="flex flex-wrap items-end gap-3">
            <Field label={f('comparison')}>
              <NativeSelect name="comparison" defaultValue={alert?.comparison ?? 'above'}>
                <NativeSelectOption value="above">{f('above')}</NativeSelectOption>
                <NativeSelectOption value="below">{f('below')}</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field label={f('threshold')}>
              <Input
                name="threshold"
                type="number"
                required
                step="any"
                defaultValue={alert?.threshold ?? 0}
                className="w-28"
              />
            </Field>
            <Field label={f('window')}>
              <NativeSelect name="windowMinutes" defaultValue={String(alert?.windowMinutes ?? 15)}>
                {ALERT_WINDOWS.map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {windowLabel(m)}
                  </NativeSelectOption>
                ))}
                {alert && !(ALERT_WINDOWS as readonly number[]).includes(alert.windowMinutes) && (
                  <NativeSelectOption value={alert.windowMinutes}>
                    {windowLabel(alert.windowMinutes)}
                  </NativeSelectOption>
                )}
              </NativeSelect>
            </Field>
          </div>
          <Field
            label={f('scope')}
            info={{ label: f('infoLabel'), title: f('scope'), body: f('scopeInfo') }}
          >
            <NativeSelect name="scope" defaultValue={alert?.everyProduct ? 'all' : 'this'}>
              <NativeSelectOption value="this">{f('scopeThis', { product })}</NativeSelectOption>
              <NativeSelectOption value="all">{f('scopeAll')}</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field
            label={f('level')}
            info={{ label: f('infoLabel'), title: f('level'), body: f('levelInfo') }}
          >
            <NativeSelect name="level" defaultValue={alert?.level ?? 'emergency'}>
              <NativeSelectOption value="emergency">{f('levelEmergency')}</NativeSelectOption>
              <NativeSelectOption value="signal">{f('levelSignal')}</NativeSelectOption>
            </NativeSelect>
          </Field>
          <div className="flex items-start gap-3">
            <Switch
              id={`${id}-on`}
              name="enabled"
              defaultChecked={alert?.enabled ?? true}
              aria-describedby={`${id}-on-body`}
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${id}-on`}>{f('enabled')}</Label>
              <p id={`${id}-on-body`} className="text-xs text-muted-foreground">
                {f('enabledBody')}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {alert && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={deleting}
                onClick={() =>
                  startTransition(async () => {
                    const data = new FormData()
                    data.set('slug', slug)
                    data.set('id', alert.id)
                    await deleteMetricAlertAction(data)
                    setOpen(false)
                  })
                }
              >
                {f('delete')}
              </Button>
            )}
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {f('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{f('save')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
