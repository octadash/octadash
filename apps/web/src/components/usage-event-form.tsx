'use client'

import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { type EventFilter, OPS_WITH_VALUE } from '@/lib/event-alerts'
import { FilterRows } from './filter-rows'
import { InfoTip } from './info-tip'
import { Button } from './ui/button'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * What the event's page shows: the property it is split by and the filters
 * on its properties. A plain GET form, so the choice lives in the address and
 * a link to it shows the same thing.
 */
export function UsageEventForm({
  path,
  hidden,
  properties,
  by,
  filters: initial,
}: {
  path: string
  /** The event, the period and the source, kept as they are. */
  hidden: [string, string][]
  /** Properties the event carries, most common first. */
  properties: string[]
  by: string | null
  filters: EventFilter[]
}) {
  const t = useTranslations('usageEvent')
  const a = useTranslations('eventAlerts')
  const f = useTranslations('eventAlerts.form')
  const [filters, setFilters] = useState(initial)
  // A split by a property the latest events no longer carry still shows as chosen.
  const options = by && !properties.includes(by) ? [by, ...properties] : properties
  const ready = filters.filter((x) => x.property.trim())
  return (
    <form method="get" action={path} className="flex flex-col gap-4">
      {hidden.map(([name, value]) => (
        <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
      ))}
      {ready.map((x, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: filters have no id of their own
        <span key={i} hidden>
          <input type="hidden" name="fk" value={x.property.trim()} />
          <input type="hidden" name="fo" value={x.op} />
          <input type="hidden" name="fv" value={OPS_WITH_VALUE.has(x.op) ? x.value : ''} />
        </span>
      ))}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="usage-event-by" className="flex items-center gap-1">
          {t('by')}
          <InfoTip label={t('byInfoLabel')} title={t('by')}>
            {t('byInfo')}
          </InfoTip>
        </Label>
        <NativeSelect id="usage-event-by" name="by" defaultValue={by ?? ''}>
          <NativeSelectOption value="">{t('byNone')}</NativeSelectOption>
          {options.map((key) => (
            <NativeSelectOption key={key} value={key}>
              {key}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <FilterRows
        filters={filters}
        onChange={setFilters}
        keys={properties}
        labels={{
          legend: t('filters'),
          info: t('filtersInfo'),
          infoLabel: t('filtersInfoLabel'),
          none: t('noFilters'),
          property: (n) => f('property', { n }),
          propertyPlaceholder: f('propertyPlaceholder'),
          op: (n) => f('op', { n }),
          value: (n) => f('value', { n }),
          remove: (n) => f('removeFilter', { n }),
          add: f('addFilter'),
          ops: (op) => a(`ops.${op}`),
        }}
      />
      <div>
        <Button type="submit" variant="outline" size="sm">
          {t('show')}
        </Button>
      </div>
    </form>
  )
}
