'use client'

import { PencilIcon, PlusIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState, useTransition } from 'react'
import { deleteEventAlertAction, saveEventAlertAction } from '@/actions/event-alerts'
import { ALERT_WINDOWS, type EventAlertFormValue, type EventFilter } from '@/lib/event-alerts'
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
 * "New alert" and "Edit" for an event alert: one event, its filters, a limit
 * in a window, the products it watches and whether it opens an emergency or a
 * signal. The filters are kept in the browser and sent as one JSON field.
 */
export function EventAlertDialog({
  slug,
  product,
  events,
  segments = [],
  alert,
}: {
  slug: string
  product: string
  /** Events this product sent lately, offered as the person types. */
  events: string[]
  /** The product's segments: an alert for this product can watch only one of them. */
  segments?: { id: string; name: string }[]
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

          <FilterRows
            filters={filters}
            onChange={setFilters}
            labels={{
              legend: f('filters'),
              info: f('filtersInfo'),
              infoLabel: f('infoLabel'),
              none: f('noFilters'),
              property: (n) => f('property', { n }),
              propertyPlaceholder: f('propertyPlaceholder'),
              op: (n) => f('op', { n }),
              value: (n) => f('value', { n }),
              remove: (n) => f('removeFilter', { n }),
              add: f('addFilter'),
              ops: (op) => t(`ops.${op}`),
            }}
          />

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
          {segments.length > 0 && (
            <Field
              label={f('segment')}
              info={{ label: f('infoLabel'), title: f('segment'), body: f('segmentInfo') }}
            >
              <NativeSelect name="segment" defaultValue={alert?.segmentId ?? ''}>
                <NativeSelectOption value="">{f('segmentEveryone')}</NativeSelectOption>
                {segments.map((s) => (
                  <NativeSelectOption key={s.id} value={s.id}>
                    {s.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}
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
