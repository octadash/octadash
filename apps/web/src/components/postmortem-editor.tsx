'use client'

import type { PostmortemAction, PostmortemStatus } from '@octadash/db'
import { CopyIcon, PlusIcon, SparklesIcon, XIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useId, useRef, useState, useTransition } from 'react'
import { draftPostmortemAction, savePostmortemAction } from '@/actions/postmortems'
import { postmortemMarkdown } from '@/lib/postmortem-markdown'
import { useCanAct } from './can-act'
import { InfoTip } from './info-tip'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Spinner } from './ui/spinner'
import { Textarea } from './ui/textarea'

const FIELDS = ['summary', 'impact', 'cause', 'resolution'] as const
type Field = (typeof FIELDS)[number]

export interface PostmortemValues {
  summary: string
  impact: string
  cause: string
  resolution: string
  actions: PostmortemAction[]
}

const same = (a: PostmortemValues, b: PostmortemValues) =>
  FIELDS.every((f) => a[f] === b[f]) && JSON.stringify(a.actions) === JSON.stringify(b.actions)

/**
 * Writes a post-mortem. What arrives from the server (someone else's save, or
 * the AI filling the empty parts) replaces the form only while it holds
 * nothing unsaved; otherwise the person is told, and their save is refused
 * rather than erasing the other version.
 */
export function PostmortemEditor({
  incidentId,
  values,
  status,
  updatedAt,
  ai,
  markdown,
}: {
  incidentId: string
  values: PostmortemValues
  status: PostmortemStatus
  /** When it was last saved (ISO); null before the first save. */
  updatedAt: string | null
  /** `ready`: the AI can draft; `running`: it is writing; null: no AI. */
  ai: 'ready' | 'running' | null
  /** The parts of the Markdown copy the form does not hold. */
  markdown: { title: string; facts: string[]; timeline: string[] }
}) {
  const t = useTranslations('postmortem')
  const canAct = useCanAct()
  const [form, setForm] = useState(values)
  const [base, setBase] = useState(values)
  const [since, setSince] = useState(updatedAt)
  const [elsewhere, setElsewhere] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [newAction, setNewAction] = useState('')
  const [pending, startTransition] = useTransition()
  const id = useId()
  const formRef = useRef(form)
  formRef.current = form
  const baseRef = useRef(base)
  baseRef.current = base

  // A newer version from the server: take it when nothing here is unsaved.
  useEffect(() => {
    if (updatedAt === since) return
    const current = formRef.current
    if (same(current, baseRef.current) || same(current, values)) {
      setForm(values)
      setBase(values)
      setSince(updatedAt)
      setElsewhere(false)
    } else {
      setElsewhere(true)
    }
  }, [updatedAt, values, since])

  const readOnly = !canAct || ai === 'running'
  const dirty = !same(form, base)

  const submit = (next: PostmortemStatus | undefined, draft = false) => {
    setMessage(null)
    startTransition(async () => {
      const input = { incidentId, ...form, status: next, since }
      const result = draft ? await draftPostmortemAction(input) : await savePostmortemAction(input)
      if (!result.ok) {
        setMessage({ ok: false, text: result.error })
        return
      }
      setBase(form)
      setSince(result.updatedAt)
      setMessage({ ok: true, text: t('saved') })
    })
  }

  const addAction = () => {
    const text = newAction.trim()
    if (!text) return
    setForm({ ...form, actions: [...form.actions, { text, done: false }] })
    setNewAction('')
  }

  const copy = async () => {
    const text = postmortemMarkdown({
      title: markdown.title,
      status: t(`status.${status}`),
      facts: markdown.facts,
      sections: FIELDS.map((f) => ({ heading: t(`fields.${f}`), body: form[f] })),
      actions: { heading: t('actions.title'), items: form.actions },
      timeline: { heading: t('timeline'), lines: markdown.timeline },
    })
    try {
      await navigator.clipboard.writeText(text)
      setMessage({ ok: true, text: t('copied') })
    } catch {
      setMessage(null)
    }
  }

  const field = (f: Field) => (
    <div key={f} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1">
        <Label htmlFor={`${id}-${f}`}>{t(`fields.${f}`)}</Label>
        <InfoTip label={t('infoLabel', { part: t(`fields.${f}`) })} title={t(`fields.${f}`)}>
          {t(`fields.${f}Info`)}
        </InfoTip>
      </div>
      <Textarea
        id={`${id}-${f}`}
        value={form[f]}
        readOnly={readOnly}
        placeholder={readOnly ? undefined : t(`fields.${f}Placeholder`)}
        onChange={(e) => setForm({ ...form, [f]: e.target.value })}
        className="min-h-24"
      />
    </div>
  )

  return (
    <div className="flex flex-col gap-5">
      {!canAct && <p className="text-sm text-muted-foreground">{t('readOnly')}</p>}
      {elsewhere && (
        <p role="alert" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('changedElsewhere')}
        </p>
      )}
      {FIELDS.map(field)}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 flex items-center gap-1 text-sm font-medium">
          {t('actions.title')}
          <InfoTip label={t('infoLabel', { part: t('actions.title') })} title={t('actions.title')}>
            {t('actions.info')}
          </InfoTip>
        </legend>
        {form.actions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('actions.none')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {form.actions.map((action, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two actions may say the same
              <li key={i} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={action.done}
                  disabled={readOnly}
                  aria-label={t('actions.done', { text: action.text })}
                  onCheckedChange={(checked) =>
                    setForm({
                      ...form,
                      actions: form.actions.map((a, j) =>
                        j === i ? { ...a, done: checked === true } : a,
                      ),
                    })
                  }
                />
                <span className={action.done ? 'text-muted-foreground line-through' : ''}>
                  {action.text}
                </span>
                {!readOnly && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('actions.remove', { text: action.text })}
                    onClick={() =>
                      setForm({ ...form, actions: form.actions.filter((_, j) => j !== i) })
                    }
                  >
                    <XIcon aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!readOnly && (
          <div className="flex gap-2">
            <Input
              aria-label={t('actions.new')}
              value={newAction}
              maxLength={500}
              placeholder={t('actions.placeholder')}
              onChange={(e) => setNewAction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addAction()
                }
              }}
            />
            <Button type="button" variant="outline" onClick={addAction}>
              <PlusIcon aria-hidden />
              {t('actions.add')}
            </Button>
          </div>
        )}
      </fieldset>

      <div className="flex flex-wrap items-center gap-2">
        {canAct && (
          <>
            <Button type="button" disabled={pending || readOnly} onClick={() => submit(undefined)}>
              {pending && <Spinner aria-hidden />}
              {t('save')}
            </Button>
            {status === 'draft' && (
              <Button
                type="button"
                variant="outline"
                disabled={pending || readOnly}
                onClick={() => submit('review')}
              >
                {t('toReview')}
              </Button>
            )}
            {status === 'review' && (
              <Button
                type="button"
                variant="outline"
                disabled={pending || readOnly}
                onClick={() => submit('done')}
              >
                {t('markDone')}
              </Button>
            )}
            {status !== 'draft' && (
              <Button
                type="button"
                variant="ghost"
                disabled={pending || readOnly}
                onClick={() => submit('draft')}
              >
                {t('backToDraft')}
              </Button>
            )}
            {ai === 'ready' && (
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => submit(undefined, true)}
              >
                <SparklesIcon aria-hidden />
                {t('ai.button')}
              </Button>
            )}
          </>
        )}
        <Button type="button" variant="ghost" onClick={copy}>
          <CopyIcon aria-hidden />
          {t('copy')}
        </Button>
      </div>
      <p
        role={message && !message.ok ? 'alert' : 'status'}
        className={message && !message.ok ? 'text-sm text-error' : 'text-sm text-muted-foreground'}
      >
        {message ? message.text : dirty && canAct ? t('unsaved') : ''}
      </p>
    </div>
  )
}
