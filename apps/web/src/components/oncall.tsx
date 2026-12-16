'use client'

import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { type ReactNode, useId, useState, useTransition } from 'react'
import {
  addOverrideAction,
  deleteOverrideAction,
  deletePolicyAction,
  deleteScheduleAction,
  newCalendarFeedAction,
  savePolicyAction,
  saveScheduleAction,
  stopCalendarFeedAction,
} from '@/actions/oncall'
import { ActionForm } from './action-form'
import { CopyField } from './copy-field'
import { Field } from './field'
import { SubmitButton } from './submit-button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog'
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
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from './ui/native-select'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'
import { Switch } from './ui/switch'

export interface Person {
  id: string
  name: string
}

export interface ZoneGroup {
  region: string
  zones: { value: string; label: string }[]
}

function Actions({ save }: { save: string }) {
  const tc = useTranslations('common')
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <DialogClose asChild>
        <Button type="button" variant="outline">
          {tc('cancel')}
        </Button>
      </DialogClose>
      <SubmitButton>{save}</SubmitButton>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Schedules

export interface HoursValue {
  days: number[]
  from: string
  to: string
}

export interface RotationValue {
  timeZone: string
  members: string[]
  shiftDays: number
  startsOn: string
  handoffTime: string
  hours: HoursValue | null
}

export interface ScheduleValue extends RotationValue {
  id: string
  name: string
  layers: (RotationValue & { name: string })[]
}

/** One layer while it is edited: the schedule's own rotation is the first. */
interface LayerDraft {
  key: number
  name: string
  timeZone: string
  members: string[]
  shiftDays: string
  startsOn: string
  handoffTime: string
  limited: boolean
  days: number[]
  from: string
  to: string
}

const WEEKDAYS = [1, 2, 3, 4, 5]
const MAX_LAYERS = 5
let nextKey = 1

function draftOf(value: RotationValue & { name?: string }): LayerDraft {
  return {
    key: nextKey++,
    name: value.name ?? '',
    timeZone: value.timeZone,
    members: value.members,
    shiftDays: String(value.shiftDays),
    startsOn: value.startsOn,
    handoffTime: value.handoffTime,
    limited: Boolean(value.hours),
    days: value.hours?.days ?? WEEKDAYS,
    from: value.hours?.from ?? '09:00',
    to: value.hours?.to ?? '18:00',
  }
}

/** What the action reads: each layer, hours only when it is limited to some. */
const sent = (layer: LayerDraft) => ({
  name: layer.name,
  timeZone: layer.timeZone,
  members: layer.members,
  shiftDays: layer.shiftDays,
  startsOn: layer.startsOn,
  handoffTime: layer.handoffTime,
  hours: layer.limited ? { days: layer.days, from: layer.from, to: layer.to } : null,
})

/**
 * New or edit schedule: a name and its rotation (the people in turn order, how
 * long each turn lasts, when they hand over, and optionally only some hours),
 * plus layers over it, each a rotation of its own. Where a later layer covers
 * the moment it wins: business hours over nights, a team per region.
 */
export function ScheduleDialog({
  schedule,
  people,
  zones,
  defaults,
  trigger,
}: {
  schedule?: ScheduleValue
  people: Person[]
  zones: ZoneGroup[]
  defaults: { timeZone: string; startsOn: string }
  trigger: ReactNode
}) {
  const t = useTranslations('onCall.schedule')
  const [open, setOpen] = useState(false)
  const fresh = () =>
    schedule
      ? [draftOf(schedule), ...schedule.layers.map(draftOf)]
      : [
          draftOf({
            timeZone: defaults.timeZone,
            members: [],
            shiftDays: 7,
            startsOn: defaults.startsOn,
            handoffTime: '09:00',
            hours: null,
          }),
        ]
  const [layers, setLayers] = useState<LayerDraft[]>(fresh)
  const change = (index: number, patch: Partial<LayerDraft>) =>
    setLayers((current) => current.map((l, i) => (i === index ? { ...l, ...patch } : l)))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setLayers(fresh())
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {schedule ? t('editTitle', { name: schedule.name }) : t('newTitle')}
          </DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={saveScheduleAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-4"
        >
          {schedule && <input type="hidden" name="id" value={schedule.id} />}
          <input type="hidden" name="layers" value={JSON.stringify(layers.map(sent))} />
          <Field label={t('name')} hint={t('nameHint')}>
            <Input name="name" defaultValue={schedule?.name ?? ''} maxLength={80} required />
          </Field>

          {layers.map((layer, index) => (
            <LayerFields
              key={layer.key}
              layer={layer}
              index={index}
              many={layers.length > 1}
              people={people}
              zones={zones}
              onChange={(patch) => change(index, patch)}
              onRemove={() => setLayers((current) => current.filter((_, i) => i !== index))}
            />
          ))}

          <div className="flex flex-col gap-1">
            <Button
              type="button"
              variant="outline"
              className="self-start"
              disabled={layers.length > MAX_LAYERS}
              onClick={() =>
                setLayers((current) => {
                  const below = current.at(-1) ?? current[0]
                  return [
                    ...current,
                    draftOf({
                      name: '',
                      timeZone: below?.timeZone ?? defaults.timeZone,
                      members: [],
                      shiftDays: 7,
                      startsOn: below?.startsOn ?? defaults.startsOn,
                      handoffTime: below?.handoffTime ?? '09:00',
                      hours: { days: WEEKDAYS, from: '09:00', to: '18:00' },
                    }),
                  ]
                })
              }
            >
              <PlusIcon data-icon="inline-start" aria-hidden />
              {t('addLayer')}
            </Button>
            <p className="text-xs text-muted-foreground">{t('addLayerHint')}</p>
          </div>
          <Actions save={schedule ? t('save') : t('create')} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** One layer's people, turns, time zone and hours. The first is the schedule's own rotation. */
function LayerFields({
  layer,
  index,
  many,
  people,
  zones,
  onChange,
  onRemove,
}: {
  layer: LayerDraft
  index: number
  many: boolean
  people: Person[]
  zones: ZoneGroup[]
  onChange: (patch: Partial<LayerDraft>) => void
  onRemove: () => void
}) {
  const t = useTranslations('onCall.schedule')
  const locale = useLocale()
  const [adding, setAdding] = useState('')
  const order = layer.members
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? t('leftPerson')
  const left = people.filter((p) => !order.includes(p.id))
  const move = (from: number, by: number) => {
    const next = [...order]
    const [item] = next.splice(from, 1)
    if (item) next.splice(from + by, 0, item)
    onChange({ members: next })
  }
  const dayName = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
  const hoursId = useId()
  const first = index === 0

  const body = (
    <>
      {!first && (
        <div className="flex items-end gap-2">
          <Field label={t('layerName')} hint={t('layerNameHint')} className="flex-1">
            <Input
              value={layer.name}
              maxLength={40}
              required
              onChange={(event) => onChange({ name: event.target.value })}
            />
          </Field>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mb-6 text-muted-foreground hover:text-destructive"
            onClick={onRemove}
            aria-label={t('removeLayer', { n: index + 1 })}
          >
            <Trash2Icon aria-hidden />
          </Button>
        </div>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-sm font-medium">{t('members')}</legend>
        <p className="text-xs text-muted-foreground">{t('membersHint')}</p>
        {order.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">
            {t('membersEmpty')}
          </p>
        ) : (
          <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {order.map((id, i) => (
              <li key={id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                <span className="w-5 text-muted-foreground tabular-nums">{i + 1}.</span>
                <span className="flex-1">{nameOf(id)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('moveUp', { name: nameOf(id) })}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUpIcon aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('moveDown', { name: nameOf(id) })}
                  disabled={i === order.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDownIcon aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('remove', { name: nameOf(id) })}
                  onClick={() => onChange({ members: order.filter((m) => m !== id) })}
                >
                  <XIcon aria-hidden />
                </Button>
              </li>
            ))}
          </ol>
        )}
        {left.length > 0 && (
          <div className="flex gap-2">
            <NativeSelect
              aria-label={t('addPerson')}
              value={adding}
              onChange={(event) => setAdding(event.target.value)}
              className="flex-1"
            >
              <NativeSelectOption value="">{t('choosePerson')}</NativeSelectOption>
              {left.map((p) => (
                <NativeSelectOption key={p.id} value={p.id}>
                  {p.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button
              type="button"
              variant="outline"
              disabled={!adding}
              onClick={() => {
                onChange({ members: [...order, adding] })
                setAdding('')
              }}
            >
              <PlusIcon data-icon="inline-start" aria-hidden />
              {t('addPerson')}
            </Button>
          </div>
        )}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t('shiftDays')}
          hint={t('shiftDaysHint')}
          info={{ label: t('shiftDaysInfoLabel'), body: t('shiftDaysInfo') }}
        >
          <Input
            type="number"
            min={1}
            max={28}
            value={layer.shiftDays}
            onChange={(event) => onChange({ shiftDays: event.target.value })}
            required
          />
        </Field>
        <Field label={t('handoffTime')} hint={t('handoffTimeHint')}>
          <Input
            type="time"
            value={layer.handoffTime}
            onChange={(event) => onChange({ handoffTime: event.target.value })}
            required
          />
        </Field>
        <Field label={t('startsOn')} hint={t('startsOnHint')}>
          <Input
            type="date"
            value={layer.startsOn}
            onChange={(event) => onChange({ startsOn: event.target.value })}
            required
          />
        </Field>
        <Field label={t('timeZone')} hint={t('timeZoneHint')}>
          <NativeSelect
            value={layer.timeZone}
            onChange={(event) => onChange({ timeZone: event.target.value })}
            className="w-full"
          >
            {zones.map((group) =>
              group.region ? (
                <NativeSelectOptGroup key={group.region} label={group.region}>
                  {group.zones.map((z) => (
                    <NativeSelectOption key={z.value} value={z.value}>
                      {z.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelectOptGroup>
              ) : (
                group.zones.map((z) => (
                  <NativeSelectOption key={z.value} value={z.value}>
                    {z.label}
                  </NativeSelectOption>
                ))
              ),
            )}
          </NativeSelect>
        </Field>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Switch
            id={hoursId}
            checked={layer.limited}
            onCheckedChange={(checked) => onChange({ limited: checked })}
            aria-describedby={`${hoursId}-hint`}
          />
          <label htmlFor={hoursId} className="text-sm font-medium">
            {t('limited')}
          </label>
        </div>
        <p id={`${hoursId}-hint`} className="-mt-2 text-xs text-muted-foreground">
          {first ? t('limitedHintFirst') : t('limitedHint')}
        </p>
        {layer.limited && (
          <>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-sm font-medium">{t('days')}</legend>
              <div className="flex flex-wrap gap-3">
                {[1, 2, 3, 4, 5, 6, 7].map((day) => {
                  const id = `${hoursId}-day-${day}`
                  return (
                    <div key={day} className="flex items-center gap-1.5">
                      <Checkbox
                        id={id}
                        checked={layer.days.includes(day)}
                        onCheckedChange={(checked) =>
                          onChange({
                            days: checked
                              ? [...layer.days, day].sort((a, b) => a - b)
                              : layer.days.filter((d) => d !== day),
                          })
                        }
                      />
                      <label htmlFor={id} className="text-sm">
                        {dayName.format(new Date(Date.UTC(2026, 11, 13 + day)))}
                      </label>
                    </div>
                  )
                })}
              </div>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('from')}>
                <Input
                  type="time"
                  value={layer.from}
                  onChange={(event) => onChange({ from: event.target.value })}
                  required
                />
              </Field>
              <Field label={t('to')} hint={t('toHint')}>
                <Input
                  type="time"
                  value={layer.to}
                  onChange={(event) => onChange({ to: event.target.value })}
                  required
                />
              </Field>
            </div>
          </>
        )}
      </div>
    </>
  )

  if (!many) return body
  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <legend className="px-1 text-sm font-semibold">
        {first
          ? t('firstLayer')
          : t('layer', { n: index + 1, name: layer.name || t('layerUnnamed') })}
      </legend>
      {body}
    </fieldset>
  )
}

export function DeleteButton({
  id,
  name,
  kind,
}: {
  id: string
  name: string
  kind: 'schedule' | 'policy' | 'override'
}) {
  const t = useTranslations(`onCall.delete.${kind}`)
  const tc = useTranslations('common')
  const action =
    kind === 'schedule'
      ? deleteScheduleAction
      : kind === 'policy'
        ? deletePolicyAction
        : deleteOverrideAction
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          aria-label={t('label', { name })}
        >
          <Trash2Icon aria-hidden />
          <span className="sr-only sm:not-sr-only">{t('trigger')}</span>
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('title', { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('body')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={action} className="flex flex-col gap-3">
          <input type="hidden" name="id" value={id} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{tc('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('trigger')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// ---------------------------------------------------------------------------
// Overrides

/**
 * Someone covers part of a schedule (a holiday, a swap): who, from when to
 * when, in the schedule's time zone. A member can only put themselves in.
 */
export function OverrideDialog({
  schedule,
  people,
  me,
  manage,
  defaults,
}: {
  schedule: { id: string; name: string; timeZone: string }
  people: Person[]
  me: string
  manage: boolean
  defaults: { from: string; to: string }
}) {
  const t = useTranslations('onCall.override')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={t('label', { name: schedule.name })}>
          <PlusIcon data-icon="inline-start" aria-hidden />
          {t('trigger')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title', { name: schedule.name })}</DialogTitle>
          <DialogDescription>{t('intro', { zone: schedule.timeZone })}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={addOverrideAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-4"
        >
          <input type="hidden" name="scheduleId" value={schedule.id} />
          {manage ? (
            <Field label={t('who')}>
              <NativeSelect name="userId" defaultValue={me} className="w-full">
                {people.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          ) : (
            <>
              <input type="hidden" name="userId" value={me} />
              <p className="text-sm text-muted-foreground">{t('onlyYou')}</p>
            </>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('from')}>
              <Input name="from" type="datetime-local" defaultValue={defaults.from} required />
            </Field>
            <Field label={t('to')}>
              <Input name="to" type="datetime-local" defaultValue={defaults.to} required />
            </Field>
          </div>
          <Field label={t('note')} hint={t('noteHint')}>
            <Input name="note" maxLength={200} />
          </Field>
          <Actions save={t('save')} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Escalation policies

type TargetKind = 'oncall' | 'person' | 'channel'

export interface PolicyValue {
  id: string
  name: string
  projectIds: string[]
  groupIds: string[]
  steps: { targets: { kind: TargetKind; id: string }[]; minutes: number }[]
  repeat: number
  enabled: boolean
}

function TargetChecks({
  legend,
  kind,
  options,
  chosen,
  toggle,
}: {
  legend: string
  kind: TargetKind
  options: { id: string; name: string }[]
  chosen: { kind: TargetKind; id: string }[]
  toggle: (kind: TargetKind, id: string, on: boolean) => void
}) {
  const base = useId()
  if (options.length === 0) return null
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {options.map((option, i) => (
          <label
            key={option.id}
            htmlFor={`${base}-${i}`}
            className="flex items-center gap-2 text-sm"
          >
            <Checkbox
              id={`${base}-${i}`}
              checked={chosen.some((c) => c.kind === kind && c.id === option.id)}
              onCheckedChange={(on) => toggle(kind, option.id, on === true)}
            />
            {option.name}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/**
 * New or edit policy: what it covers (every product, or chosen products and
 * groups), then its steps (who each tells, and how long to wait for someone
 * to take it before the next), and how many times it runs again.
 */
export function PolicyDialog({
  policy,
  schedules,
  people,
  channels,
  products,
  groups,
  trigger,
}: {
  policy?: PolicyValue
  schedules: { id: string; name: string }[]
  people: Person[]
  channels: { id: string; name: string }[]
  products: { id: string; name: string }[]
  groups: { id: string; name: string }[]
  trigger: ReactNode
}) {
  const t = useTranslations('onCall.policy')
  const [open, setOpen] = useState(false)
  const fresh = () =>
    policy?.steps ?? [
      {
        targets: schedules[0] ? [{ kind: 'oncall' as const, id: schedules[0].id }] : [],
        minutes: 10,
      },
    ]
  const [steps, setSteps] = useState(fresh)
  const [scope, setScope] = useState(
    policy && policy.projectIds.length + policy.groupIds.length > 0 ? 'some' : 'all',
  )
  const toggle = (index: number) => (kind: TargetKind, id: string, on: boolean) =>
    setSteps((current) =>
      current.map((step, i) =>
        i !== index
          ? step
          : {
              ...step,
              targets: on
                ? [...step.targets, { kind, id }]
                : step.targets.filter((x) => !(x.kind === kind && x.id === id)),
            },
      ),
    )
  const base = useId()

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setSteps(fresh())
          setScope(policy && policy.projectIds.length + policy.groupIds.length > 0 ? 'some' : 'all')
        }
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {policy ? t('editTitle', { name: policy.name }) : t('newTitle')}
          </DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={savePolicyAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-5"
        >
          {policy && <input type="hidden" name="id" value={policy.id} />}
          <input type="hidden" name="steps" value={JSON.stringify(steps)} />
          <input type="hidden" name="scope" value={scope} />
          <Field label={t('name')} hint={t('nameHint')}>
            <Input name="name" defaultValue={policy?.name ?? ''} maxLength={80} required />
          </Field>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium">{t('covers')}</legend>
            <RadioGroup value={scope} onValueChange={setScope} className="flex flex-col gap-2">
              <label htmlFor={`${base}-all`} className="flex items-center gap-2 text-sm">
                <RadioGroupItem id={`${base}-all`} value="all" />
                {t('coversAll')}
              </label>
              <label htmlFor={`${base}-some`} className="flex items-center gap-2 text-sm">
                <RadioGroupItem id={`${base}-some`} value="some" />
                {t('coversSome')}
              </label>
            </RadioGroup>
            {scope === 'some' && (
              <div className="flex flex-col gap-3 rounded-lg border border-border p-3">
                {groups.length > 0 && (
                  <fieldset className="flex flex-col gap-1.5">
                    <legend className="mb-1 text-xs font-medium text-muted-foreground">
                      {t('groups')}
                    </legend>
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                      {groups.map((g, i) => (
                        <label
                          key={g.id}
                          htmlFor={`${base}-g${i}`}
                          className="flex items-center gap-2 text-sm"
                        >
                          <Checkbox
                            id={`${base}-g${i}`}
                            name="group"
                            value={g.id}
                            defaultChecked={policy?.groupIds.includes(g.id)}
                          />
                          {g.name}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="mb-1 text-xs font-medium text-muted-foreground">
                    {t('products')}
                  </legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {products.map((p, i) => (
                      <label
                        key={p.id}
                        htmlFor={`${base}-p${i}`}
                        className="flex items-center gap-2 text-sm"
                      >
                        <Checkbox
                          id={`${base}-p${i}`}
                          name="project"
                          value={p.id}
                          defaultChecked={policy?.projectIds.includes(p.id)}
                        />
                        {p.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <p className="text-xs text-muted-foreground">{t('coversHint')}</p>
              </div>
            )}
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1.5 text-sm font-medium">{t('steps')}</legend>
            <ol className="flex flex-col gap-3">
              {steps.map((step, index) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id; their place is who they are
                  key={index}
                  className="flex flex-col gap-3 rounded-lg border border-border p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-medium">
                      {index === 0 ? t('firstStep') : t('nextStep', { n: index + 1 })}
                    </h3>
                    {steps.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setSteps((current) => current.filter((_, i) => i !== index))}
                      >
                        <XIcon aria-hidden />
                        {t('removeStep')}
                      </Button>
                    )}
                  </div>
                  <TargetChecks
                    legend={t('oncallIn')}
                    kind="oncall"
                    options={schedules}
                    chosen={step.targets}
                    toggle={toggle(index)}
                  />
                  <TargetChecks
                    legend={t('people')}
                    kind="person"
                    options={people}
                    chosen={step.targets}
                    toggle={toggle(index)}
                  />
                  <TargetChecks
                    legend={t('channels')}
                    kind="channel"
                    options={channels}
                    chosen={step.targets}
                    toggle={toggle(index)}
                  />
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <label htmlFor={`${base}-w${index}`}>
                      {index === steps.length - 1 ? t('waitLast') : t('wait')}
                    </label>
                    <Input
                      id={`${base}-w${index}`}
                      type="number"
                      min={1}
                      max={1440}
                      value={step.minutes}
                      onChange={(event) =>
                        setSteps((current) =>
                          current.map((s, i) =>
                            i === index ? { ...s, minutes: Number(event.target.value) } : s,
                          ),
                        )
                      }
                      className="w-24"
                    />
                    <span>{t('minutes')}</span>
                  </div>
                </li>
              ))}
            </ol>
            {steps.length < 10 && (
              <Button
                type="button"
                variant="outline"
                className="self-start"
                onClick={() => setSteps((current) => [...current, { targets: [], minutes: 10 }])}
              >
                <PlusIcon data-icon="inline-start" aria-hidden />
                {t('addStep')}
              </Button>
            )}
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('repeat')}
              hint={t('repeatHint')}
              info={{ label: t('repeatInfoLabel'), body: t('repeatInfo') }}
            >
              <Input
                name="repeat"
                type="number"
                min={0}
                max={9}
                defaultValue={policy?.repeat ?? 1}
                required
              />
            </Field>
            <div className="flex items-center gap-2 self-end text-sm">
              <Switch
                id={`${base}-enabled`}
                name="enabled"
                defaultChecked={policy?.enabled ?? true}
              />
              <label htmlFor={`${base}-enabled`}>{t('enabled')}</label>
            </div>
          </div>
          <Actions save={policy ? t('save') : t('create')} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Calendar

/**
 * The person's own turns as a calendar to subscribe to. The link is shown
 * once; making a new one stops the old.
 */
export function CalendarFeed({ has, lang }: { has: boolean; lang: string }) {
  const t = useTranslations('onCall.calendar')
  const tc = useTranslations('common')
  const [url, setUrl] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <div className="flex flex-col gap-3">
      {url ? (
        <div role="status" className="flex flex-col gap-2">
          <p className="text-sm font-medium text-ok">{t('once')}</p>
          <CopyField
            value={`${url}?lang=${lang}`}
            label={t('link')}
            copyLabel={tc('copy')}
            copiedLabel={tc('copied')}
          />
          <p className="text-xs text-muted-foreground">{t('how')}</p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{has ? t('active') : t('none')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setUrl((await newCalendarFeedAction()).url)
            })
          }
        >
          {has ? t('newLink') : t('make')}
        </Button>
        {has && !url && (
          <ActionForm action={stopCalendarFeedAction}>
            <SubmitButton variant="ghost">{t('stop')}</SubmitButton>
          </ActionForm>
        )}
      </div>
    </div>
  )
}
