'use client'

import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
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

export interface ScheduleValue {
  id: string
  name: string
  timeZone: string
  members: string[]
  shiftDays: number
  startsOn: string
  handoffTime: string
}

/**
 * New or edit schedule: a name, the people in turn order (add, move up or
 * down, remove), how long each turn lasts and when they hand over.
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
  const [order, setOrder] = useState<string[]>(schedule?.members ?? [])
  const [adding, setAdding] = useState('')
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? t('leftPerson')
  const left = people.filter((p) => !order.includes(p.id))
  const move = (index: number, by: number) =>
    setOrder((current) => {
      const next = [...current]
      const [item] = next.splice(index, 1)
      if (item) next.splice(index + by, 0, item)
      return next
    })
  const listId = useId()

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setOrder(schedule?.members ?? [])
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
          {order.map((id) => (
            <input key={id} type="hidden" name="member" value={id} />
          ))}
          <Field label={t('name')} hint={t('nameHint')}>
            <Input name="name" defaultValue={schedule?.name ?? ''} maxLength={80} required />
          </Field>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium">{t('members')}</legend>
            <p className="text-xs text-muted-foreground">{t('membersHint')}</p>
            {order.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">
                {t('membersEmpty')}
              </p>
            ) : (
              <ol
                id={listId}
                className="flex flex-col divide-y divide-border rounded-lg border border-border"
              >
                {order.map((id, index) => (
                  <li key={id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                    <span className="w-5 text-muted-foreground tabular-nums">{index + 1}.</span>
                    <span className="flex-1">{nameOf(id)}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('moveUp', { name: nameOf(id) })}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUpIcon aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('moveDown', { name: nameOf(id) })}
                      disabled={index === order.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDownIcon aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('remove', { name: nameOf(id) })}
                      onClick={() => setOrder((current) => current.filter((m) => m !== id))}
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
                    setOrder((current) => [...current, adding])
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
                name="shiftDays"
                type="number"
                min={1}
                max={28}
                defaultValue={schedule?.shiftDays ?? 7}
                required
              />
            </Field>
            <Field label={t('handoffTime')} hint={t('handoffTimeHint')}>
              <Input
                name="handoffTime"
                type="time"
                defaultValue={schedule?.handoffTime ?? '09:00'}
                required
              />
            </Field>
            <Field label={t('startsOn')} hint={t('startsOnHint')}>
              <Input
                name="startsOn"
                type="date"
                defaultValue={schedule?.startsOn ?? defaults.startsOn}
                required
              />
            </Field>
            <Field label={t('timeZone')} hint={t('timeZoneHint')}>
              <NativeSelect
                name="timeZone"
                defaultValue={schedule?.timeZone ?? defaults.timeZone}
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
          <Actions save={schedule ? t('save') : t('create')} />
        </ActionForm>
      </DialogContent>
    </Dialog>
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
