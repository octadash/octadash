'use client'

import { MailIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { subscribeStatusAction } from '@/actions/status-subscribe'
import { ActionForm } from './action-form'
import { SubmitButton } from './submit-button'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'

export interface StatusSubscribeLabels {
  title: string
  intro: string
  email: string
  placeholder: string
  every: string
  some: string
  systems: string
  submit: string
  sent: string
}

/**
 * "Get updates by e-mail" on a public status page. Texts come from the page
 * (its language, not the visitor's). Systems go back by their position on
 * the page, never by an id.
 */
export function StatusSubscribe({
  slug,
  systems,
  labels,
}: {
  slug: string
  systems: { section: string; name: string }[]
  labels: StatusSubscribeLabels
}) {
  const base = useId()
  const [mode, setMode] = useState<'every' | 'some'>('every')
  const [sent, setSent] = useState(false)
  // Grouped as on the page, so two systems with the same name stay apart.
  const groups: { section: string; items: { name: string; i: number }[] }[] = []
  systems.forEach(({ section, name }, i) => {
    const group = groups.find((g) => g.section === section)
    if (group) group.items.push({ name, i })
    else groups.push({ section, items: [{ name, i }] })
  })
  return (
    <section
      aria-labelledby={`${base}-title`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 id={`${base}-title`} className="flex items-center gap-2 font-semibold">
          <MailIcon className="size-4" aria-hidden />
          {labels.title}
        </h2>
        <p className="text-sm text-muted-foreground">{labels.intro}</p>
      </div>
      {sent ? (
        <p role="status" className="text-sm">
          {labels.sent}
        </p>
      ) : (
        <ActionForm action={subscribeStatusAction} onDone={() => setSent(true)}>
          <input type="hidden" name="page" value={slug} />
          {/* For bots only: people never see it. */}
          <input
            type="text"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden
            className="hidden"
          />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${base}-email`}>{labels.email}</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id={`${base}-email`}
                name="email"
                type="email"
                required
                autoComplete="email"
                placeholder={labels.placeholder}
                className="sm:max-w-xs"
              />
              <SubmitButton>{labels.submit}</SubmitButton>
            </div>
          </div>
          {systems.length > 1 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="sr-only">{labels.systems}</legend>
              <input type="hidden" name="every" value={mode} />
              <RadioGroup
                value={mode}
                onValueChange={(v) => setMode(v === 'some' ? 'some' : 'every')}
                className="flex flex-wrap gap-4"
              >
                <div className="flex items-center gap-2">
                  <RadioGroupItem id={`${base}-every`} value="every" />
                  <Label htmlFor={`${base}-every`} className="font-normal">
                    {labels.every}
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem id={`${base}-some`} value="some" />
                  <Label htmlFor={`${base}-some`} className="font-normal">
                    {labels.some}
                  </Label>
                </div>
              </RadioGroup>
              {mode === 'some' && (
                <div className="ml-6 flex flex-col gap-3">
                  {groups.map((group) => (
                    <div key={group.section} className="flex flex-col gap-2">
                      {groups.length > 1 && group.section && (
                        <p className="text-sm font-medium text-muted-foreground">{group.section}</p>
                      )}
                      {group.items.map(({ name, i }) => (
                        <div key={i} className="flex items-center gap-2">
                          <Checkbox
                            id={`${base}-s${i}`}
                            name="system"
                            value={String(i)}
                            aria-label={
                              groups.length > 1 && group.section
                                ? `${group.section}, ${name}`
                                : undefined
                            }
                          />
                          <Label htmlFor={`${base}-s${i}`} className="font-normal">
                            {name}
                          </Label>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </fieldset>
          )}
        </ActionForm>
      )}
    </section>
  )
}
