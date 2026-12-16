'use client'

import { PlusIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'
import {
  addStatusUpdateAction,
  createStatusIncidentAction,
  createStatusPageAction,
  deleteStatusIncidentAction,
  deleteStatusPageAction,
  saveStatusComponentsAction,
  saveStatusPageAction,
} from '@/actions/status-pages'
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
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from './ui/native-select'
import { Switch } from './ui/switch'
import { Textarea } from './ui/textarea'

const STATES = ['investigating', 'identified', 'monitoring', 'resolved'] as const
const IMPACTS = ['minor', 'major', 'critical'] as const

function DialogButtons({ submit }: { submit: string }) {
  const t = useTranslations('common')
  return (
    <div className="flex justify-end gap-2">
      <DialogClose asChild>
        <Button type="button" variant="ghost" size="lg">
          {t('cancel')}
        </Button>
      </DialogClose>
      <SubmitButton size="lg">{submit}</SubmitButton>
    </div>
  )
}

/** "New status page": a title, what it covers (one product or one group) and its language. */
export function NewStatusPageDialog({
  products,
  groups,
}: {
  products: { id: string; name: string }[]
  groups: { id: string; name: string }[]
}) {
  const t = useTranslations('statusPages')
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="lg">
          <PlusIcon aria-hidden />
          {t('new')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('new')}</DialogTitle>
          <DialogDescription>{t('newIntro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={createStatusPageAction} className="flex flex-col gap-5">
          <Field label={t('scope')} hint={t('scopeHint')}>
            <NativeSelect name="scope" required className="w-full" defaultValue="">
              <NativeSelectOption value="" disabled>
                {t('scopePick')}
              </NativeSelectOption>
              <NativeSelectOptGroup label={t('products')}>
                {products.map((p) => (
                  <NativeSelectOption key={p.id} value={`p:${p.id}`}>
                    {p.name}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
              {groups.length > 0 && (
                <NativeSelectOptGroup label={t('groups')}>
                  {groups.map((g) => (
                    <NativeSelectOption key={g.id} value={`g:${g.id}`}>
                      {g.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelectOptGroup>
              )}
            </NativeSelect>
          </Field>
          <Field label={t('titleField')} hint={t('titleHint')}>
            <Input name="title" required maxLength={100} placeholder={t('titlePlaceholder')} />
          </Field>
          <LocaleField />
          <DialogButtons submit={t('create')} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

function LocaleField({ value }: { value?: string }) {
  const t = useTranslations('statusPages')
  return (
    <Field label={t('locale')} hint={t('localeHint')}>
      <NativeSelect name="locale" defaultValue={value ?? 'en'} className="w-full">
        <NativeSelectOption value="en">English</NativeSelectOption>
        <NativeSelectOption value="pt-BR">Português</NativeSelectOption>
      </NativeSelect>
    </Field>
  )
}

/** The page itself: texts, address, own domain and whether it is public. */
export function StatusPageSettingsForm({
  page,
  pathPrefix,
}: {
  page: {
    id: string
    title: string
    intro: string | null
    locale: string
    slug: string
    domain: string | null
    published: boolean
  }
  /** `https://octadash.example.com/status/`. */
  pathPrefix: string
}) {
  const t = useTranslations('statusPages')
  const publishedId = useId()
  return (
    <ActionForm action={saveStatusPageAction} doneMessage={t('saved')}>
      <input type="hidden" name="pageId" value={page.id} />
      <Field label={t('titleField')}>
        <Input name="title" required maxLength={100} defaultValue={page.title} />
      </Field>
      <Field
        label={t('introField')}
        hint={t('introHint')}
        info={{ label: t('introInfoLabel'), body: t('introInfo') }}
      >
        <Textarea name="intro" maxLength={1000} defaultValue={page.intro ?? ''} rows={2} />
      </Field>
      <LocaleField value={page.locale} />
      <Field
        label={t('slug')}
        hint={`${pathPrefix}${page.slug}`}
        info={{ label: t('slugInfoLabel'), body: t('slugInfo') }}
      >
        <Input
          name="slug"
          required
          pattern="[a-z0-9][a-z0-9\-]{1,62}"
          maxLength={63}
          defaultValue={page.slug}
        />
      </Field>
      <Field
        label={t('domain')}
        hint={t('domainHint')}
        info={{ label: t('domainInfoLabel'), title: t('domainInfoTitle'), body: t('domainInfo') }}
      >
        <Input
          name="domain"
          maxLength={253}
          defaultValue={page.domain ?? ''}
          placeholder="status.example.com"
          inputMode="url"
          autoComplete="off"
        />
      </Field>
      <div className="flex items-start gap-3">
        <Switch
          id={publishedId}
          name="published"
          defaultChecked={page.published}
          aria-describedby={`${publishedId}-hint`}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor={publishedId} className="text-sm leading-none font-medium">
            {t('published')}
          </label>
          <span id={`${publishedId}-hint`} className="text-xs text-muted-foreground">
            {t('publishedHint')}
          </span>
        </div>
      </div>
      <SubmitButton className="self-start">{t('save')}</SubmitButton>
    </ActionForm>
  )
}

/**
 * Which monitors the page shows, under which name and section. Every monitor
 * of what the page covers is listed; one left unchecked never shows.
 */
export function StatusComponentsForm({
  pageId,
  monitors,
}: {
  pageId: string
  monitors: {
    id: string
    monitorName: string
    productName: string
    shown: boolean
    name: string
    section: string
  }[]
}) {
  const t = useTranslations('statusPages')
  return (
    <ActionForm action={saveStatusComponentsAction} doneMessage={t('saved')}>
      <input type="hidden" name="pageId" value={pageId} />
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {monitors.map((m) => (
          <ComponentRow key={m.id} monitor={m} />
        ))}
      </ul>
      <SubmitButton className="self-start">{t('saveComponents')}</SubmitButton>
    </ActionForm>
  )
}

function ComponentRow({
  monitor,
}: {
  monitor: {
    id: string
    monitorName: string
    productName: string
    shown: boolean
    name: string
    section: string
  }
}) {
  const t = useTranslations('statusPages')
  const id = useId()
  const [shown, setShown] = useState(monitor.shown)
  return (
    <li className="flex flex-col gap-3 px-3 py-3 sm:flex-row sm:items-end">
      <input type="hidden" name="monitor" value={monitor.id} />
      <div className="flex min-w-48 flex-1 items-start gap-2">
        <Checkbox
          id={id}
          name={`show:${monitor.id}`}
          checked={shown}
          onCheckedChange={(v) => setShown(v === true)}
          className="mt-0.5"
        />
        <label htmlFor={id} className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">{monitor.monitorName}</span>
          <span className="text-xs text-muted-foreground">{monitor.productName}</span>
        </label>
      </div>
      <Field label={t('componentName')} className="sm:w-52">
        <Input
          name={`name:${monitor.id}`}
          maxLength={80}
          defaultValue={monitor.name}
          disabled={!shown}
          required={shown}
        />
      </Field>
      <Field label={t('section')} className="sm:w-40">
        <Input
          name={`section:${monitor.id}`}
          maxLength={80}
          defaultValue={monitor.section}
          disabled={!shown}
          placeholder={t('sectionPlaceholder')}
        />
      </Field>
    </li>
  )
}

export interface IncidentPage {
  id: string
  title: string
  components: { monitorId: string; name: string }[]
}

/**
 * "Write an incident": what customers read on the status page. From an
 * emergency, it comes with the emergency and its monitor already chosen.
 */
export function StatusIncidentDialog({
  pages,
  emergencyId,
  affects = [],
  trigger,
  defaultTitle,
}: {
  pages: IncidentPage[]
  emergencyId?: string
  /** Monitors already ticked. */
  affects?: string[]
  trigger?: string
  defaultTitle?: string
}) {
  const t = useTranslations('statusPages')
  const [open, setOpen] = useState(false)
  const [pageId, setPageId] = useState(pages[0]?.id ?? '')
  const page = pages.find((p) => p.id === pageId)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={emergencyId ? 'outline' : 'default'} className="self-start">
          {!emergencyId && <PlusIcon aria-hidden />}
          {trigger ?? t('writeIncident')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('writeIncident')}</DialogTitle>
          <DialogDescription>{t('writeIntro')}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={createStatusIncidentAction}
          className="flex flex-col gap-5"
          onDone={() => setOpen(false)}
        >
          {emergencyId && <input type="hidden" name="emergencyId" value={emergencyId} />}
          {pages.length > 1 ? (
            <Field label={t('page')}>
              <NativeSelect
                name="pageId"
                value={pageId}
                onChange={(e) => setPageId(e.target.value)}
                className="w-full"
              >
                {pages.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.title}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          ) : (
            <input type="hidden" name="pageId" value={pageId} />
          )}
          <Field label={t('incidentTitle')} hint={t('incidentTitleHint')}>
            <Input
              name="title"
              required
              maxLength={200}
              defaultValue={defaultTitle}
              placeholder={t('incidentTitlePlaceholder')}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('impactField')}
              info={{ label: t('impactInfoLabel'), body: t('impactInfo') }}
            >
              <NativeSelect name="impact" defaultValue="major" className="w-full">
                {IMPACTS.map((impact) => (
                  <NativeSelectOption key={impact} value={impact}>
                    {t(`impact.${impact}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <StateField />
          </div>
          <Field label={t('message')} hint={t('messageHint')}>
            <Textarea name="body" required maxLength={5000} rows={4} />
          </Field>
          {page && page.components.length > 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-sm font-medium">{t('affects')}</legend>
              <ul className="flex max-h-48 flex-col gap-2 overflow-y-auto">
                {page.components.map((c) => (
                  <AffectCheck
                    key={`${page.id}-${c.monitorId}`}
                    component={c}
                    checked={affects.includes(c.monitorId)}
                  />
                ))}
              </ul>
            </fieldset>
          )}
          <DialogButtons submit={t('publish')} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

function AffectCheck({
  component,
  checked,
}: {
  component: { monitorId: string; name: string }
  checked: boolean
}) {
  const id = useId()
  return (
    <li className="flex items-center gap-2">
      <Checkbox id={id} name="affects" value={component.monitorId} defaultChecked={checked} />
      <label htmlFor={id} className="text-sm">
        {component.name}
      </label>
    </li>
  )
}

function StateField({ value }: { value?: string }) {
  const t = useTranslations('statusPages')
  return (
    <Field label={t('stateField')} info={{ label: t('stateInfoLabel'), body: t('stateInfo') }}>
      <NativeSelect name="state" defaultValue={value ?? 'investigating'} className="w-full">
        {STATES.map((state) => (
          <NativeSelectOption key={state} value={state}>
            {t(`state.${state}`)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  )
}

/** "Post an update" on an incident; Resolved ends it. */
export function StatusUpdateDialog({
  incidentId,
  title,
  state,
}: {
  incidentId: string
  title: string
  state: string
}) {
  const t = useTranslations('statusPages')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          {t('postUpdate')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('postUpdate')}</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={addStatusUpdateAction}
          className="flex flex-col gap-5"
          onDone={() => setOpen(false)}
        >
          <input type="hidden" name="incidentId" value={incidentId} />
          <StateField value={state === 'resolved' ? 'resolved' : state} />
          <Field label={t('message')} hint={t('messageHint')}>
            <Textarea name="body" required maxLength={5000} rows={4} />
          </Field>
          <DialogButtons submit={t('publish')} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

function ConfirmDelete({
  action,
  name,
  value,
  labels,
}: {
  action: typeof deleteStatusPageAction
  name: string
  value: string
  labels: { trigger: string; title: string; body: string }
}) {
  const t = useTranslations('common')
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="self-start text-muted-foreground hover:text-destructive"
        >
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={action} className="flex flex-col gap-3">
          <input type="hidden" name={name} value={value} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.trigger}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function DeleteStatusPage({ pageId, title }: { pageId: string; title: string }) {
  const t = useTranslations('statusPages')
  return (
    <ConfirmDelete
      action={deleteStatusPageAction}
      name="pageId"
      value={pageId}
      labels={{
        trigger: t('delete'),
        title: t('deleteTitle', { title }),
        body: t('deleteBody'),
      }}
    />
  )
}

export function DeleteStatusIncident({ incidentId, title }: { incidentId: string; title: string }) {
  const t = useTranslations('statusPages')
  return (
    <ConfirmDelete
      action={deleteStatusIncidentAction}
      name="incidentId"
      value={incidentId}
      labels={{
        trigger: t('deleteIncident'),
        title: t('deleteIncidentTitle', { title }),
        body: t('deleteIncidentBody'),
      }}
    />
  )
}
