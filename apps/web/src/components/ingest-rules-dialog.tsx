'use client'

import {
  type DropRule,
  type IngestRules,
  MASK_KINDS,
  MAX_DROP_RULES,
  MAX_MASK_RULES,
  type MaskKind,
  type MaskRule,
  RULE_FIELDS,
  RULE_KINDS,
  RULE_OPS,
  type RuleKind,
} from '@octadash/db/ingest-rules'
import { FilterIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'
import { setSourceRulesAction } from '@/actions/ingest-limits'
import { ActionForm } from './action-form'
import { Field } from './field'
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
import { NativeSelect, NativeSelectOption } from './ui/native-select'

const percentOf = (share: number | undefined) =>
  share === undefined ? '' : String(Math.round(share * 10_000) / 100)

/**
 * Settings › Usage and limits: what one source's items lose before they are
 * stored. A share of logs below warn and of traces, rules that leave items out
 * (health check logs, a noisy event, a pattern from Logs), and more to mask
 * than the defaults. Everything left out is counted.
 */
export function IngestRulesDialog({
  source,
  name,
  rules,
}: {
  source: string
  name: string
  rules: IngestRules
}) {
  const t = useTranslations('ingestLimits.rulesDialog')
  const tc = useTranslations('common')
  const id = useId()
  const [open, setOpen] = useState(false)
  const [drop, setDrop] = useState<DropRule[]>(rules.drop ?? [])
  const [mask, setMask] = useState<MaskRule[]>(rules.mask ?? [])
  const count =
    (rules.drop?.length ?? 0) +
    (rules.mask?.length ?? 0) +
    (rules.logSample !== undefined ? 1 : 0) +
    (rules.spanSample !== undefined ? 1 : 0)

  const change = (index: number, patch: Partial<DropRule>) =>
    setDrop((all) =>
      all.map((rule, i) => {
        if (i !== index) return rule
        const next = { ...rule, ...patch }
        // A new kind keeps the field only when that kind has it.
        if (patch.kind && !(RULE_FIELDS[patch.kind] as readonly string[]).includes(next.field)) {
          next.field = RULE_FIELDS[patch.kind][0]
        }
        return next
      }),
    )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setDrop(rules.drop ?? [])
          setMask(rules.mask ?? [])
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={t('triggerLabel', { name })}>
          <FilterIcon aria-hidden />
          {count ? t('triggerCount', { count }) : t('trigger')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('title', { name })}</DialogTitle>
          <DialogDescription>{t('body')}</DialogDescription>
        </DialogHeader>
        <ActionForm action={setSourceRulesAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="source" value={source} />
          <input type="hidden" name="drop" value={JSON.stringify(drop)} />
          <input type="hidden" name="mask" value={JSON.stringify(mask)} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('logSample')} hint={t('logSampleHint')}>
              <Input
                name="logSample"
                inputMode="decimal"
                defaultValue={percentOf(rules.logSample)}
                placeholder="100"
              />
            </Field>
            <Field label={t('spanSample')} hint={t('spanSampleHint')}>
              <Input
                name="spanSample"
                inputMode="decimal"
                defaultValue={percentOf(rules.spanSample)}
                placeholder="100"
              />
            </Field>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('dropTitle')}</legend>
            {drop.length === 0 && <p className="text-sm text-muted-foreground">{t('noRules')}</p>}
            <ul className="flex flex-col gap-2">
              {drop.map((rule, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and are edited in place
                <li key={index} className="flex flex-wrap items-center gap-2">
                  <NativeSelect
                    aria-label={t('kind')}
                    value={rule.kind}
                    onChange={(e) => change(index, { kind: e.target.value as RuleKind })}
                  >
                    {RULE_KINDS.map((k) => (
                      <NativeSelectOption key={k} value={k}>
                        {t(`kinds.${k}`)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <NativeSelect
                    aria-label={t('field')}
                    value={rule.field}
                    onChange={(e) => change(index, { field: e.target.value })}
                  >
                    {RULE_FIELDS[rule.kind].map((f) => (
                      <NativeSelectOption key={f} value={f}>
                        {t(`fields.${f}`)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <NativeSelect
                    aria-label={t('op')}
                    value={rule.op}
                    onChange={(e) => change(index, { op: e.target.value as DropRule['op'] })}
                  >
                    {RULE_OPS.map((o) => (
                      <NativeSelectOption key={o} value={o}>
                        {t(`ops.${o}`)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Input
                    id={`${id}-value-${index}`}
                    aria-label={t('value')}
                    className="min-w-40 flex-1"
                    value={rule.value}
                    maxLength={500}
                    onChange={(e) => change(index, { value: e.target.value })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('remove')}
                    onClick={() => setDrop((all) => all.filter((_, i) => i !== index))}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
            {drop.length < MAX_DROP_RULES && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() =>
                  setDrop((all) => [
                    ...all,
                    { kind: 'logs', field: 'body', op: 'contains', value: '' },
                  ])
                }
              >
                <PlusIcon aria-hidden />
                {t('add')}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">{t('dropHint')}</p>
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('maskTitle')}</legend>
            <p className="text-xs text-muted-foreground">{t('maskBody')}</p>
            {mask.length > 0 && (
              <ul className="flex flex-col gap-2">
                {mask.map((rule, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and are edited in place
                  <li key={index} className="flex flex-wrap items-center gap-2">
                    <NativeSelect
                      aria-label={t('maskKind')}
                      value={rule.kind}
                      onChange={(e) =>
                        setMask((all) =>
                          all.map((r, i) =>
                            i === index ? { ...r, kind: e.target.value as MaskKind } : r,
                          ),
                        )
                      }
                    >
                      {MASK_KINDS.map((k) => (
                        <NativeSelectOption key={k} value={k}>
                          {t(`maskKinds.${k}`)}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                    <Input
                      aria-label={t(`maskValue.${rule.kind}`)}
                      placeholder={t(`maskPlaceholder.${rule.kind}`)}
                      className="min-w-40 flex-1 font-mono"
                      value={rule.value}
                      maxLength={100}
                      onChange={(e) =>
                        setMask((all) =>
                          all.map((r, i) => (i === index ? { ...r, value: e.target.value } : r)),
                        )
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('remove')}
                      onClick={() => setMask((all) => all.filter((_, i) => i !== index))}
                    >
                      <Trash2Icon aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {mask.length < MAX_MASK_RULES && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => setMask((all) => [...all, { kind: 'attribute', value: '' }])}
              >
                <PlusIcon aria-hidden />
                {t('maskAdd')}
              </Button>
            )}
          </fieldset>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{t('save')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
