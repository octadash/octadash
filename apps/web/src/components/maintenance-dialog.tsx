'use client'

import { PencilIcon, PlusIcon, SearchIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'
import {
  deleteMaintenanceAction,
  endMaintenanceAction,
  saveMaintenanceAction,
} from '@/actions/maintenance'
import { ActionForm } from './action-form'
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
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Textarea } from './ui/textarea'

export interface MaintenanceProduct {
  id: string
  name: string
  monitors: { id: string; name: string }[]
}

export interface MaintenanceDraft {
  id: string
  title: string
  body: string | null
  /** The organization's wall clock: `2026-12-20T02:00`. */
  startsAt: string
  endsAt: string
  whole: string[]
  monitors: string[]
  repeat: 'daily' | 'weekly' | null
  /** `2027-03-31`, or empty. */
  repeatUntil: string
}

/**
 * Schedules a maintenance window, or changes one. What it covers: whole
 * products (every monitor and every other emergency of the product) or single
 * monitors (only their down emergency).
 */
export function MaintenanceDialog({
  products,
  timeZone,
  draft,
  defaults,
}: {
  products: MaintenanceProduct[]
  timeZone: string
  draft?: MaintenanceDraft
  /** For a new window: from now to an hour from now, on the wall clock. */
  defaults: { startsAt: string; endsAt: string }
}) {
  const t = useTranslations('maintenance')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  const [whole, setWhole] = useState(() => new Set(draft?.whole ?? []))
  const [monitors, setMonitors] = useState(() => new Set(draft?.monitors ?? []))
  const [query, setQuery] = useState('')
  const [repeat, setRepeat] = useState(draft?.repeat ?? '')
  const needle = query.trim().toLocaleLowerCase()
  const shown = needle
    ? products.filter(
        (p) =>
          p.name.toLocaleLowerCase().includes(needle) ||
          p.monitors.some((m) => m.name.toLocaleLowerCase().includes(needle)),
      )
    : products
  const toggle = (set: Set<string>, value: string, on: boolean) => {
    const next = new Set(set)
    if (on) next.add(value)
    else next.delete(value)
    return next
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {draft ? (
          <Button variant="ghost" size="sm">
            <PencilIcon aria-hidden />
            {t('edit')}
          </Button>
        ) : (
          <Button size="lg">
            <PlusIcon aria-hidden />
            {t('new')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{draft ? t('editTitle') : t('new')}</DialogTitle>
          <DialogDescription>{t('dialogIntro')}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={saveMaintenanceAction}
          className="flex flex-col gap-5"
          onDone={() => setOpen(false)}
        >
          {draft && <input type="hidden" name="windowId" value={draft.id} />}
          {[...whole].map((id) => (
            <input key={id} type="hidden" name="whole" value={id} />
          ))}
          {[...monitors].map((value) => (
            <input key={value} type="hidden" name="monitor" value={value} />
          ))}
          <Field label={t('titleField')} hint={t('titleHint')}>
            <Input
              name="title"
              required
              maxLength={200}
              defaultValue={draft?.title}
              placeholder={t('titlePlaceholder')}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('starts')} hint={t('zone', { zone: timeZone })}>
              <Input
                type="datetime-local"
                name="startsAt"
                required
                defaultValue={draft?.startsAt ?? defaults.startsAt}
              />
            </Field>
            <Field label={t('ends')} hint={t('zone', { zone: timeZone })}>
              <Input
                type="datetime-local"
                name="endsAt"
                required
                defaultValue={draft?.endsAt ?? defaults.endsAt}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('repeat')}
              hint={t('repeatHint')}
              info={{ label: t('repeatInfoLabel'), body: t('repeatInfo') }}
            >
              <NativeSelect
                name="repeat"
                value={repeat}
                onChange={(event) => setRepeat(event.target.value as typeof repeat)}
                className="w-full"
              >
                <NativeSelectOption value="">{t('repeatNone')}</NativeSelectOption>
                <NativeSelectOption value="daily">{t('repeatDaily')}</NativeSelectOption>
                <NativeSelectOption value="weekly">{t('repeatWeekly')}</NativeSelectOption>
              </NativeSelect>
            </Field>
            {repeat && (
              <Field label={t('repeatUntil')} hint={t('repeatUntilHint')}>
                <Input type="date" name="repeatUntil" defaultValue={draft?.repeatUntil ?? ''} />
              </Field>
            )}
          </div>
          <Field
            label={t('body')}
            hint={t('bodyHint')}
            info={{ label: t('bodyInfoLabel'), body: t('bodyInfo') }}
          >
            <Textarea name="body" maxLength={5000} rows={3} defaultValue={draft?.body ?? ''} />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 flex w-full items-center justify-between text-sm font-medium">
              {t('covers')}
              <span className="font-normal text-muted-foreground">
                {t('chosen', { count: whole.size + monitors.size })}
              </span>
            </legend>
            <p className="text-xs text-muted-foreground">{t('coversHint')}</p>
            {products.length > 6 && (
              <div className="flex items-center gap-2 rounded-lg border border-input px-2.5">
                <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('search')}
                  aria-label={t('search')}
                  className="h-9 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                />
              </div>
            )}
            <ul className="flex max-h-72 flex-col overflow-y-auto rounded-lg border border-input">
              {shown.map((product) => (
                <ProductTargets
                  key={product.id}
                  product={product}
                  whole={whole.has(product.id)}
                  chosen={monitors}
                  onWhole={(on) => {
                    setWhole((current) => toggle(current, product.id, on))
                    // The whole product covers its monitors: they need no line of their own.
                    if (on)
                      setMonitors(
                        (current) =>
                          new Set([...current].filter((v) => !v.startsWith(`${product.id}:`))),
                      )
                  }}
                  onMonitor={(monitorId, on) =>
                    setMonitors((current) => toggle(current, `${product.id}:${monitorId}`, on))
                  }
                />
              ))}
              {shown.length === 0 && (
                <li className="px-3 py-2 text-sm text-muted-foreground">{t('noMatch')}</li>
              )}
            </ul>
          </fieldset>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="lg">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton size="lg">{draft ? tc('save') : t('schedule')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

function ProductTargets({
  product,
  whole,
  chosen,
  onWhole,
  onMonitor,
}: {
  product: MaintenanceProduct
  whole: boolean
  chosen: Set<string>
  onWhole: (on: boolean) => void
  onMonitor: (monitorId: string, on: boolean) => void
}) {
  const t = useTranslations('maintenance')
  const id = useId()
  return (
    <li className="flex flex-col gap-2 border-b border-border px-3 py-2.5 last:border-b-0">
      <div className="flex items-center gap-2">
        <Checkbox id={id} checked={whole} onCheckedChange={(v) => onWhole(v === true)} />
        <label htmlFor={id} className="flex flex-col">
          <span className="text-sm font-medium">{product.name}</span>
          <span className="text-xs text-muted-foreground">{t('wholeProduct')}</span>
        </label>
      </div>
      {product.monitors.length > 0 && (
        <ul className="ml-6 flex flex-col gap-1.5">
          {product.monitors.map((m) => (
            <MonitorTarget
              key={m.id}
              name={m.name}
              checked={whole || chosen.has(`${product.id}:${m.id}`)}
              disabled={whole}
              onChange={(on) => onMonitor(m.id, on)}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

function MonitorTarget({
  name,
  checked,
  disabled,
  onChange,
}: {
  name: string
  checked: boolean
  disabled: boolean
  onChange: (on: boolean) => void
}) {
  const id = useId()
  return (
    <li className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(v === true)}
      />
      <label htmlFor={id} className="text-sm">
        {name}
      </label>
    </li>
  )
}

/**
 * "End now" for a window that is on, "Call off" for one ahead; on a repeating
 * window, "Skip this one" (the next occurrence stays).
 */
export function EndMaintenance({
  windowId,
  phase,
  repeating,
}: {
  windowId: string
  phase: 'now' | 'next'
  repeating?: boolean
}) {
  const t = useTranslations('maintenance')
  return (
    <ActionForm action={endMaintenanceAction} className="contents">
      <input type="hidden" name="windowId" value={windowId} />
      <SubmitButton variant="outline" size="sm">
        {phase === 'now' ? t('endNow') : repeating ? t('skip') : t('callOff')}
      </SubmitButton>
    </ActionForm>
  )
}

export function DeleteMaintenance({ windowId, title }: { windowId: string; title: string }) {
  const t = useTranslations('maintenance')
  const tc = useTranslations('common')
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive">
          {t('delete')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('deleteTitle', { title })}</AlertDialogTitle>
          <AlertDialogDescription>{t('deleteBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={deleteMaintenanceAction} className="flex flex-col gap-3">
          <input type="hidden" name="windowId" value={windowId} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{tc('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('delete')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
