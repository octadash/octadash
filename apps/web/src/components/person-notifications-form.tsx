'use client'

import { useId, useState } from 'react'
import { savePersonNotificationsAction } from '@/actions/notifications'
import { ActionForm } from './action-form'
import { Option, OptionGroup } from './choice'
import { InfoTip } from './info-tip'
import { SubmitButton } from './submit-button'
import { Checkbox } from './ui/checkbox'
import { Label } from './ui/label'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui/table'

export interface PersonNotificationsLabels {
  caption: string
  topic: string
  /** "Emergencies by E-mail": the name of one checkbox, for screen readers. */
  by: string
  scope: string
  every: string
  some: string
  pickProducts: string
  save: string
  saved: string
}

/**
 * One person's choices: a grid of topics by destinations (their e-mail and
 * each of their own channels), then which products. Nothing checked in a row
 * means that topic reaches them only through the team's channels.
 */
export function PersonNotificationsForm({
  topics,
  destinations,
  routes,
  products,
  projectIds,
  labels,
}: {
  topics: { id: string; label: string; hint: string; info: string; infoLabel: string }[]
  destinations: { id: string; label: string }[]
  routes: Record<string, string[]>
  products: { id: string; name: string }[]
  projectIds: string[] | null
  labels: PersonNotificationsLabels
}) {
  const [scope, setScope] = useState<'every' | 'some'>(projectIds ? 'some' : 'every')
  const uid = useId()
  return (
    <ActionForm
      action={savePersonNotificationsAction}
      doneMessage={labels.saved}
      className="flex flex-col gap-5"
    >
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableCaption className="sr-only">{labels.caption}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{labels.topic}</TableHead>
              {destinations.map((d) => (
                <TableHead key={d.id} scope="col" className="text-center">
                  {d.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {topics.map((topic) => (
              <TableRow key={topic.id}>
                <TableHead
                  scope="row"
                  className="h-auto py-2 align-top font-normal whitespace-normal"
                >
                  <span className="flex items-center gap-1 font-medium text-foreground">
                    {topic.label}
                    <InfoTip label={topic.infoLabel} title={topic.label}>
                      {topic.info}
                    </InfoTip>
                  </span>
                  <span className="text-xs text-muted-foreground">{topic.hint}</span>
                </TableHead>
                {destinations.map((d) => (
                  <TableCell key={d.id} className="text-center">
                    <Checkbox
                      name={`route.${topic.id}`}
                      value={d.id}
                      defaultChecked={routes[topic.id]?.includes(d.id)}
                      aria-label={labels.by
                        .replace('{topic}', topic.label)
                        .replace('{destination}', d.label)}
                    />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <OptionGroup legend={labels.scope}>
        <Option
          name="scope"
          value="every"
          checked={scope === 'every'}
          onChange={() => setScope('every')}
        >
          {labels.every}
        </Option>
        <Option
          name="scope"
          value="some"
          checked={scope === 'some'}
          disabled={products.length === 0}
          onChange={() => setScope('some')}
        >
          {labels.some}
        </Option>
      </OptionGroup>
      {scope === 'some' && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm text-muted-foreground">{labels.pickProducts}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {products.map((p) => (
              <div key={p.id} className="flex items-center gap-2">
                <Checkbox
                  id={`${uid}-${p.id}`}
                  name="product"
                  value={p.id}
                  defaultChecked={projectIds?.includes(p.id)}
                />
                <Label htmlFor={`${uid}-${p.id}`} className="font-normal">
                  {p.name}
                </Label>
              </div>
            ))}
          </div>
        </fieldset>
      )}
      <SubmitButton className="self-start">{labels.save}</SubmitButton>
    </ActionForm>
  )
}
