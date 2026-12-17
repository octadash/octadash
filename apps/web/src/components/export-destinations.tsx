'use client'

import {
  DatabaseIcon,
  HistoryIcon,
  PauseIcon,
  PlayIcon,
  SendIcon,
  SquareIcon,
  WebhookIcon,
} from 'lucide-react'
import { useTranslations } from 'next-intl'
import { type ReactNode, useState } from 'react'
import {
  backfillExportDestinationAction,
  deleteExportDestinationAction,
  saveExportDestinationAction,
  testExportDestinationAction,
  toggleExportDestinationAction,
} from '@/actions/export-destinations'
import { EXPORT_KIND_NAMES } from '@/lib/export-kinds'
import { ActionForm } from './action-form'
import { Option, OptionGroup } from './choice'
import { Field } from './field'
import { FormNotice } from './form-notice'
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
import { Label } from './ui/label'

type Type = 'webhook' | 's3'

/** What the dialog starts with: a saved destination, or the defaults of a new one. */
export interface DestinationValues {
  id?: string
  name: string
  type: Type
  kinds: string[]
  /** Slugs; empty for every product. */
  products: string[]
  format: 'ndjson' | 'csv'
  everyMinutes: number
  /** Fields that are not secret. */
  config: Record<string, string>
  /** Keys of the secrets saved; their values never reach the browser. */
  savedSecrets: string[]
}

const INTERVALS = [5, 60, 1440] as const
const FIELDS: Record<
  Type,
  { key: string; secret?: boolean; optional?: boolean; wide?: boolean }[]
> = {
  webhook: [
    { key: 'url', wide: true },
    { key: 'secret', secret: true, optional: true, wide: true },
  ],
  s3: [
    { key: 'endpoint', wide: true },
    { key: 'bucket' },
    { key: 'region', optional: true },
    { key: 'prefix', optional: true, wide: true },
    { key: 'accessKeyId' },
    { key: 'secretAccessKey', secret: true },
  ],
}

/** Adds a continuous export destination, or edits one when `values.id` is set (the type is then fixed). */
export function ExportDestinationDialog({
  trigger,
  values,
  products,
}: {
  trigger: ReactNode
  values: DestinationValues
  products: { slug: string; name: string }[]
}) {
  const t = useTranslations('exportDestinations')
  const tk = useTranslations('dataExport')
  const [open, setOpen] = useState(false)
  const [type, setType] = useState<Type>(values.type)
  const [every, setEvery] = useState(values.everyMinutes)
  const [format, setFormat] = useState(values.format)
  const [scope, setScope] = useState<'all' | 'chosen'>(values.products.length ? 'chosen' : 'all')
  const editing = Boolean(values.id)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setType(values.type)
          setEvery(values.everyMinutes)
          setFormat(values.format)
          setScope(values.products.length ? 'chosen' : 'all')
        }
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? t('editTitle') : t('newTitle')}</DialogTitle>
          <DialogDescription>{t('dialogIntro')}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={saveExportDestinationAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-5"
        >
          {values.id && <input type="hidden" name="id" value={values.id} />}
          <input type="hidden" name="type" value={type} />
          <input type="hidden" name="everyMinutes" value={every} />
          <input type="hidden" name="format" value={format} />

          {!editing && (
            <OptionGroup legend={t('type')}>
              {(['webhook', 's3'] as const).map((option) => (
                <Option
                  key={option}
                  name="typeChoice"
                  checked={type === option}
                  onChange={() => {
                    setType(option)
                    setEvery(option === 'webhook' ? 5 : 60)
                  }}
                >
                  {option === 'webhook' ? (
                    <WebhookIcon className="size-4" aria-hidden />
                  ) : (
                    <DatabaseIcon className="size-4" aria-hidden />
                  )}
                  {t(`types.${option}`)}
                </Option>
              ))}
            </OptionGroup>
          )}
          <p className="text-sm text-muted-foreground">{t(`typeHelp.${type}`)}</p>

          {/* Keyed by type so switching type starts the fields fresh. */}
          <div key={type} className="grid gap-4 sm:grid-cols-2">
            <Field label={t('name')} className="sm:col-span-2">
              <Input
                name="name"
                defaultValue={values.name}
                placeholder={t(`namePlaceholder.${type}`)}
                maxLength={80}
                required
              />
            </Field>
            {FIELDS[type].map((field) => {
              const saved = field.secret && values.savedSecrets.includes(field.key)
              return (
                <Field
                  key={field.key}
                  label={
                    field.optional
                      ? t('optional', { label: t(`fields.${field.key}`) })
                      : t(`fields.${field.key}`)
                  }
                  className={field.wide ? 'sm:col-span-2' : undefined}
                  hint={saved ? t('secretSaved') : undefined}
                  info={{
                    label: t('about', { label: t(`fields.${field.key}`) }),
                    body: t(`fieldInfo.${field.key}`),
                  }}
                >
                  <Input
                    name={`field.${field.key}`}
                    type={
                      field.secret
                        ? 'password'
                        : field.key === 'url' || field.key === 'endpoint'
                          ? 'url'
                          : 'text'
                    }
                    autoComplete="off"
                    defaultValue={field.secret ? '' : (values.config[field.key] ?? '')}
                    placeholder={saved ? '••••••••' : t(`placeholders.${field.key}`)}
                    required={!field.optional && !saved}
                  />
                </Field>
              )
            })}
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium">{t('kinds')}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {EXPORT_KIND_NAMES.map((kind) => (
                <div key={kind} className="flex items-start gap-2">
                  <Checkbox
                    id={`kind-${kind}`}
                    name="kinds"
                    value={kind}
                    defaultChecked={values.kinds.includes(kind)}
                    className="mt-0.5"
                  />
                  <Label htmlFor={`kind-${kind}`} className="flex flex-col items-start gap-0.5">
                    <span>{tk(`kinds.${kind}`)}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {tk(`kindHelp.${kind}`)}
                    </span>
                  </Label>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t('kindsNote')}</p>
          </fieldset>

          <OptionGroup legend={t('products')}>
            <Option
              name="scope"
              value="all"
              checked={scope === 'all'}
              onChange={() => setScope('all')}
            >
              {t('allProducts')}
            </Option>
            <Option
              name="scope"
              value="chosen"
              checked={scope === 'chosen'}
              disabled={products.length === 0}
              onChange={() => setScope('chosen')}
            >
              {t('chosenProducts')}
            </Option>
          </OptionGroup>
          {scope === 'chosen' && (
            <div className="-mt-3 grid gap-2 sm:grid-cols-2">
              {products.map((product) => (
                <div key={product.slug} className="flex items-center gap-2">
                  <Checkbox
                    id={`product-${product.slug}`}
                    name="products"
                    value={product.slug}
                    defaultChecked={values.products.includes(product.slug)}
                  />
                  <Label htmlFor={`product-${product.slug}`}>{product.name}</Label>
                </div>
              ))}
            </div>
          )}

          <div className="grid gap-5 sm:grid-cols-2">
            <OptionGroup legend={t('every')}>
              {INTERVALS.map((minutes) => (
                <Option
                  key={minutes}
                  name="everyChoice"
                  checked={every === minutes}
                  onChange={() => setEvery(minutes)}
                >
                  {t(`intervals.${minutes}`)}
                </Option>
              ))}
            </OptionGroup>
            <OptionGroup legend={t('format')}>
              {(['ndjson', 'csv'] as const).map((option) => (
                <Option
                  key={option}
                  name="formatChoice"
                  checked={format === option}
                  onChange={() => setFormat(option)}
                >
                  {t(`formats.${option}`)}
                </Option>
              ))}
            </OptionGroup>
          </div>

          <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center">
            <SubmitButton variant="outline" name="intent" value="test">
              <SendIcon />
              {t('test')}
            </SubmitButton>
            <div className="min-w-0 flex-1">
              <FormNotice />
            </div>
            <div className="flex gap-2 sm:justify-end">
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {t('cancel')}
                </Button>
              </DialogClose>
              <SubmitButton>{editing ? t('save') : t('create')}</SubmitButton>
            </div>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Sends the past to a destination from a chosen day: what was written before
 * it began, oldest first, a little at each run.
 */
function BackfillDialog({ id, name }: { id: string; name: string }) {
  const t = useTranslations('exportDestinations.backfill')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <HistoryIcon />
          {t('button')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title', { name })}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={backfillExportDestinationAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-4"
        >
          <input type="hidden" name="id" value={id} />
          <Field label={t('from')} hint={t('fromHint')}>
            <Input
              name="from"
              type="date"
              required
              max={new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)}
            />
          </Field>
          <FormNotice />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {t('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{t('start')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** Test, send the past, pause or resume, and delete, on one saved destination. */
export function ExportDestinationActions({
  id,
  name,
  enabled,
  backfilling = false,
}: {
  id: string
  name: string
  enabled: boolean
  /** A backfill is going: it can be stopped instead of started. */
  backfilling?: boolean
}) {
  const t = useTranslations('exportDestinations')
  return (
    <div className="flex flex-wrap items-center gap-1">
      <ActionForm action={testExportDestinationAction} className="flex items-center gap-2">
        <input type="hidden" name="id" value={id} />
        <SubmitButton variant="ghost" size="sm">
          <SendIcon />
          {t('test')}
        </SubmitButton>
        <FormNotice />
      </ActionForm>
      {backfilling ? (
        <ActionForm action={backfillExportDestinationAction}>
          <input type="hidden" name="id" value={id} />
          <SubmitButton variant="ghost" size="sm" name="intent" value="stop">
            <SquareIcon />
            {t('backfill.stop')}
          </SubmitButton>
        </ActionForm>
      ) : (
        <BackfillDialog id={id} name={name} />
      )}
      <ActionForm action={toggleExportDestinationAction}>
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="enabled" value={enabled ? 'false' : 'true'} />
        <SubmitButton variant="ghost" size="sm">
          {enabled ? <PauseIcon /> : <PlayIcon />}
          {enabled ? t('pause') : t('resume')}
        </SubmitButton>
      </ActionForm>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-destructive"
          >
            {t('delete')}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteTitle', { name })}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <ActionForm action={deleteExportDestinationAction} className="flex flex-col gap-3">
            <input type="hidden" name="id" value={id} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
              <SubmitButton variant="destructive">{t('delete')}</SubmitButton>
            </div>
          </ActionForm>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
