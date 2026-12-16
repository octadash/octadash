'use client'

import { AtSignIcon } from 'lucide-react'
import { useState } from 'react'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

export interface MentionLabels {
  /** "Notify": the button with nobody picked. */
  trigger: string
  /** "Notify (#)": with someone picked. */
  picked: string
  /** "Who hears about it": the menu's heading. */
  heading: string
  /** Under the heading: how they hear about it. */
  hint: string
}

/**
 * Picks the members a comment tells. Sends one `mention` per person with the
 * form; "@Ana" typed in the text works too, on the server.
 */
export function MentionPicker({
  members,
  labels,
}: {
  members: { id: string; name: string }[]
  labels: MentionLabels
}) {
  const [picked, setPicked] = useState<string[]>([])
  if (members.length === 0) return null
  return (
    <>
      {picked.map((id) => (
        <input key={id} type="hidden" name="mention" value={id} />
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            <AtSignIcon aria-hidden />
            {picked.length === 0
              ? labels.trigger
              : labels.picked.replace('#', String(picked.length))}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-auto">
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            {labels.heading}
            <span className="text-xs font-normal text-muted-foreground">{labels.hint}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {members.map((member) => (
            <DropdownMenuCheckboxItem
              key={member.id}
              checked={picked.includes(member.id)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(on) =>
                setPicked((list) =>
                  on ? [...list, member.id] : list.filter((id) => id !== member.id),
                )
              }
            >
              {member.name}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
