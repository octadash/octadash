'use client'

import { ChevronDownIcon, NewspaperIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { saveSummaryAction } from '@/actions/alerts'
import { ActionForm } from './action-form'
import { InfoTip } from './info-tip'
import { SavedNote } from './rule-form'
import { Button } from './ui/button'
import { Card } from './ui/card'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Switch } from './ui/switch'

export interface SummaryFormLabels {
  title: string
  body: string
  info: { label: string; title: string; body: string }
  enabled: string
  hour: string
  /** "in America/Sao_Paulo": the zone the hour follows. */
  zone: string
  sendTo: string
  allChannels: string
  channelsCount: string
  noChannels: string
  saved: string
}

/**
 * The daily summary of the organization: on or off, the hour it goes out and
 * where. Saves itself on each change and says so, like an alert rule.
 */
export function SummaryForm({
  summary,
  channels,
  hours,
  canEdit,
  labels,
}: {
  summary: { enabled: boolean; hour: number; channelIds: string[] | null }
  channels: { id: string; name: string }[]
  /** "08:00" for each hour of the day, in the viewer's language. */
  hours: string[]
  canEdit: boolean
  labels: SummaryFormLabels
}) {
  const [enabled, setEnabled] = useState(summary.enabled)
  const [hour, setHour] = useState(summary.hour)
  const [chosen, setChosen] = useState<string[]>(summary.channelIds ?? [])
  const [changes, setChanges] = useState(0)
  const anchor = useRef<HTMLInputElement>(null)
  const uid = useId()

  useEffect(() => {
    if (changes > 0) anchor.current?.form?.requestSubmit()
  }, [changes])
  const changed = () => setChanges((n) => n + 1)

  const channelText =
    chosen.length === 0
      ? labels.allChannels
      : chosen.length === 1
        ? (channels.find((c) => c.id === chosen[0])?.name ?? labels.allChannels)
        : labels.channelsCount.replace('#', String(chosen.length))

  return (
    <Card className="gap-0 py-0">
      <ActionForm action={saveSummaryAction} className="flex flex-col gap-3 px-4 py-4">
        <input ref={anchor} type="hidden" name="hour" value={hour} />
        {enabled && <input type="hidden" name="enabled" value="on" />}
        {chosen.map((id) => (
          <input key={id} type="hidden" name="channel" value={id} />
        ))}
        <fieldset disabled={!canEdit} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex max-w-md flex-col gap-1">
              <h2 className="flex items-center gap-1.5 font-medium">
                <NewspaperIcon className="size-4 text-brand" aria-hidden />
                {labels.title}
                <InfoTip label={labels.info.label} title={labels.info.title}>
                  {labels.info.body}
                </InfoTip>
              </h2>
              <p className="text-sm text-muted-foreground">{labels.body}</p>
            </div>
            <span className="flex items-center gap-2 text-sm">
              <Switch
                id={`${uid}-enabled`}
                checked={enabled}
                disabled={!canEdit}
                onCheckedChange={(on) => {
                  setEnabled(on)
                  changed()
                }}
              />
              <label htmlFor={`${uid}-enabled`}>{labels.enabled}</label>
            </span>
          </div>
          {enabled && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <span className="flex items-center gap-2">
                <label htmlFor={`${uid}-hour`} className="text-muted-foreground">
                  {labels.hour}
                </label>
                <NativeSelect
                  id={`${uid}-hour`}
                  size="sm"
                  value={hour}
                  aria-describedby={`${uid}-zone`}
                  onChange={(event) => {
                    setHour(Number(event.currentTarget.value))
                    changed()
                  }}
                >
                  {hours.map((text, value) => (
                    <NativeSelectOption key={text} value={value}>
                      {text}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <span id={`${uid}-zone`} className="text-muted-foreground">
                  {labels.zone}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span className="text-muted-foreground">{labels.sendTo}</span>
                {channels.length === 0 ? (
                  <span className="text-muted-foreground">{labels.noChannels}</span>
                ) : (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm" disabled={!canEdit}>
                        {channelText}
                        <ChevronDownIcon />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuCheckboxItem
                        checked={chosen.length === 0}
                        onCheckedChange={() => {
                          setChosen([])
                          changed()
                        }}
                      >
                        {labels.allChannels}
                      </DropdownMenuCheckboxItem>
                      <DropdownMenuSeparator />
                      {channels.map((channel) => (
                        <DropdownMenuCheckboxItem
                          key={channel.id}
                          checked={chosen.includes(channel.id)}
                          onSelect={(event) => event.preventDefault()}
                          onCheckedChange={(on) => {
                            setChosen((now) =>
                              on ? [...now, channel.id] : now.filter((id) => id !== channel.id),
                            )
                            changed()
                          }}
                        >
                          {channel.name}
                        </DropdownMenuCheckboxItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </span>
            </div>
          )}
          <SavedNote text={labels.saved} />
        </fieldset>
      </ActionForm>
    </Card>
  )
}
