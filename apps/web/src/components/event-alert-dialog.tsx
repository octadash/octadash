'use client'

import { PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState, useTransition } from 'react'
import { deleteEventAlertAction, saveEventAlertAction } from '@/actions/event-alerts'
import {
  ALERT_WINDOWS,
  type EventAlertFormValue,
  type EventFilter,
  FILTER_OPS,
  OPS_WITH_VALUE,
} from '@/lib/event-alerts'
import { ActionForm } from './action-form'
import { Field } from './field'
import { InfoTip } from './info-tip'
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
 * "New alert" and "Edit" for an event alert: one event, its filters, a limit
 * in a window, the products it watches and whether it opens an emergency or a
 * signal. The filters are kept in the browser and sent as one JSON field.
 */
export function EventAlertDialog({
  slug,
  product,
  events,
  alert,
}: {
  slug: string
  product: string
  /** Events this product sent lately, offered as the person types. */
  events: string[]
  alert?: EventAlertFormValue
}) {
  const t = useTranslations('eventAlerts')
  const f = useTranslations('eventAlerts.form')
  const id = useId()
  const [open, setOpen] = useState(false)
  const [filters, setFilters] = useState<EventFilter[]>(alert?.filters ?? [])
  const [measure, setMeasure] = useState(alert?.measure ?? 'count')
  const [deleting, startTransition] = useTransition()
  const reset = (next: boolean) => {
    setOpen(next)
    if (next) {
      setFilters(alert?.filters ?? [])
      setMeasure(alert?.measure ?? 'count')
    }
  }
  const change = (i: number, patch: Partial<EventFilter>) =>
    setFilters((list) => list.map((item, j) => (j === i ? { ...item, ...patch } : item)))
  const windowLabel = (minutes: number) =>
    minutes < 60 ? t('minutes', { count: minutes }) : t('hours', { count: minutes / 60 })

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        {alert ? (
          <Button variant="ghost" size="icon-sm" aria-label={t('edit', { name: alert.name })}>
            <PencilIcon aria-hidden />
          </Button>
        ) : (
          <Button variant="outline" size="sm">
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('new')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{alert ? f('editTitle') : f('title')}</DialogTitle>
          <DialogDescription>{f('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveEventAlertAction} onDone={() => setOpen(false)}>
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
            label={f('event')}
            info={{ label: f('infoLabel'), title: f('event'), body: f('eventInfo') }}
          >
            <Input
              name="event"
              required
              maxLength={200}
              list={`${id}-events`}
              defaultValue={alert?.event}
              placeholder={f('eventPlaceholder')}
              className="font-mono"
            />
          </Field>
          <datalist id={`${id}-events`}>
            {events.map((e) => (
              <option key={e} value={e} />
            ))}
          </datalist>

          <fieldset className="flex flex-col gap-2">
            <legend className="flex items-center gap-1 pb-1.5 text-sm leading-none font-medium">
              {f('filters')}
              <InfoTip label={f('infoLabel')} title={f('filters')}>
                {f('filtersInfo')}
              </InfoTip>
            </legend>
            {filters.length === 0 && (
              <p className="text-xs text-muted-foreground">{f('noFilters')}</p>
            )}
            {filters.map((filter, i) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
                key={i}
                className="flex flex-wrap items-center gap-2"
              >
                <Input
                  aria-label={f('property', { n: i + 1 })}
                  value={filter.property}
                  onChange={(e) => change(i, { property: e.target.value })}
                  placeholder={f('propertyPlaceholder')}
                  maxLength={200}
                  className="w-36 font-mono"
                />
                <NativeSelect
                  aria-label={f('op', { n: i + 1 })}
                  value={filter.op}
                  onChange={(e) => change(i, { op: e.target.value as EventFilter['op'] })}
                >
                  {FILTER_OPS.map((op) => (
                    <NativeSelectOption key={op} value={op}>
                      {t(`ops.${op}`)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {OPS_WITH_VALUE.has(filter.op) && (
                  <Input
                    aria-label={f('value', { n: i + 1 })}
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
                  aria-label={f('removeFilter', { n: i + 1 })}
                  onClick={() => setFilters((list) => list.filter((_, j) => j !== i))}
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
                onClick={() =>
                  setFilters((list) => [...list, { property: '', op: 'is', value: '' }])
                }
              >
                <PlusIcon data-icon="inline-start" aria-hidden />
                {f('addFilter')}
              </Button>
            )}
          </fieldset>

          <Field
            label={f('measure')}
            info={{ label: f('infoLabel'), title: f('measure'), body: f('measureInfo') }}
          >
            <NativeSelect
              name="measure"
              value={measure}
              onChange={(e) => setMeasure(e.target.value === 'sum' ? 'sum' : 'count')}
            >
              <NativeSelectOption value="count">{f('measureCount')}</NativeSelectOption>
              <NativeSelectOption value="sum">{f('measureSum')}</NativeSelectOption>
            </NativeSelect>
          </Field>
          {measure === 'sum' && (
            <Field label={f('measureProperty')}>
              <Input
                name="measureProperty"
                required
                maxLength={200}
                defaultValue={alert?.measureProperty}
                placeholder={f('measurePropertyPlaceholder')}
                className="font-mono"
              />
            </Field>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <Field
              label={f('comparison')}
              info={{ label: f('infoLabel'), title: f('comparison'), body: f('comparisonInfo') }}
            >
              <NativeSelect name="comparison" defaultValue={alert?.comparison ?? 'at_least'}>
                <NativeSelectOption value="at_least">{f('atLeast')}</NativeSelectOption>
                <NativeSelectOption value="fewer_than">{f('fewerThan')}</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field label={f('threshold')}>
              <Input
                name="threshold"
                type="number"
                required
                min={0}
                step="any"
                defaultValue={alert?.threshold ?? 1}
                className="w-28"
              />
            </Field>
            <Field label={f('window')}>
              <NativeSelect name="windowMinutes" defaultValue={String(alert?.windowMinutes ?? 60)}>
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
                    await deleteEventAlertAction(data)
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
