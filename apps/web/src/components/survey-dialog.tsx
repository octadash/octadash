'use client'

import type { SurveyKind } from '@octadash/db'
import { PencilIcon, PlusIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useId, useState, useTransition } from 'react'
import { deleteSurveyAction, saveSurveyAction, setSurveyActiveAction } from '@/actions/usage'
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
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Switch } from './ui/switch'
import { Textarea } from './ui/textarea'

export interface SurveyValue {
  id: string
  kind: SurveyKind
  question: string
  afterDays: number
  active: boolean
  options: string[]
  page: string | null
  segmentId: string | null
}

/**
 * "New survey" and "Edit": the kind (NPS, CSAT, multiple choice or a feedback
 * button), the question people read, the options of a multiple choice, the
 * page and the segment it is limited to and, for all but the feedback button,
 * the days after their first visit before it is asked. Owners and admins
 * only: it shows on the site.
 */
export function SurveyDialog({
  slug,
  survey,
  segments,
}: {
  slug: string
  survey?: SurveyValue
  segments: { id: string; name: string }[]
}) {
  const t = useTranslations('surveys')
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<SurveyKind>(survey?.kind ?? 'nps')
  const [deleting, startTransition] = useTransition()
  const activeId = useId()
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {survey ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('edit', { question: survey.question })}
          >
            <PencilIcon aria-hidden />
          </Button>
        ) : (
          <Button size="sm">
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('new')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{survey ? t('editTitle') : t('newTitle')}</DialogTitle>
          <DialogDescription>{t('dialogIntro')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={saveSurveyAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="slug" value={slug} />
          {survey && <input type="hidden" name="id" value={survey.id} />}
          <Field label={t('kind')} hint={t(`kindHints.${kind}`)}>
            <NativeSelect
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as SurveyKind)}
              className="w-full"
            >
              <NativeSelectOption value="nps">{t('kinds.nps')}</NativeSelectOption>
              <NativeSelectOption value="csat">{t('kinds.csat')}</NativeSelectOption>
              <NativeSelectOption value="choice">{t('kinds.choice')}</NativeSelectOption>
              <NativeSelectOption value="feedback">{t('kinds.feedback')}</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field label={t('question')} hint={t('questionHint')}>
            <Textarea
              name="question"
              required
              maxLength={200}
              rows={2}
              defaultValue={survey?.question}
              placeholder={t(`placeholders.${kind}`)}
            />
          </Field>
          {kind === 'choice' && (
            <Field label={t('options')} hint={t('optionsHint')}>
              <Textarea
                name="options"
                required
                rows={4}
                defaultValue={survey?.options.join('\n')}
              />
            </Field>
          )}
          <Field label={t('page')} hint={t('pageHint')}>
            <Input
              name="page"
              maxLength={200}
              defaultValue={survey?.page ?? ''}
              placeholder="/pricing"
              className="font-mono"
              spellCheck={false}
              autoCapitalize="off"
            />
          </Field>
          <Field
            label={t('segment')}
            hint={segments.length === 0 ? t('noSegments') : t('segmentHint')}
          >
            <NativeSelect
              name="segment"
              defaultValue={survey?.segmentId ?? ''}
              className="w-full"
              disabled={segments.length === 0}
            >
              <NativeSelectOption value="">{t('everyone')}</NativeSelectOption>
              {segments.map((s) => (
                <NativeSelectOption key={s.id} value={s.id}>
                  {s.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          {kind !== 'feedback' && (
            <Field label={t('afterDays')} hint={t('afterDaysHint')}>
              <Input
                name="afterDays"
                type="number"
                min={0}
                max={365}
                required
                defaultValue={survey?.afterDays ?? 7}
                className="w-24"
              />
            </Field>
          )}
          <div className="flex items-center gap-2">
            <Checkbox id={activeId} name="active" defaultChecked={survey?.active ?? false} />
            <Label htmlFor={activeId}>{t('activeNow')}</Label>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {survey && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={deleting}
                onClick={() =>
                  startTransition(async () => {
                    const data = new FormData()
                    data.set('slug', slug)
                    data.set('id', survey.id)
                    await deleteSurveyAction(data)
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
            <SubmitButton>{survey ? t('save') : t('create')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** "Showing on the site" for one survey, saved at once. */
export function SurveyActiveSwitch({
  slug,
  survey,
  disabled,
}: {
  slug: string
  survey: SurveyValue
  disabled: boolean
}) {
  const t = useTranslations('surveys')
  const id = useId()
  const [checked, setChecked] = useState(survey.active)
  const [pending, startTransition] = useTransition()
  useEffect(() => setChecked(survey.active), [survey.active])
  return (
    <div className="flex items-center gap-2">
      <Switch
        id={id}
        checked={checked}
        disabled={disabled || pending}
        onCheckedChange={(value) => {
          setChecked(value)
          const form = new FormData()
          form.set('slug', slug)
          form.set('id', survey.id)
          form.set('on', String(value))
          startTransition(() => setSurveyActiveAction(form))
        }}
      />
      <Label htmlFor={id} className="text-sm">
        {t('active')}
      </Label>
    </div>
  )
}
