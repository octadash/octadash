'use client'

import { PlusIcon } from 'lucide-react'
import Link from 'next/link'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

export type AccountArea = 'costs' | 'money'

/**
 * "Connect an account": what it reads. Every account is the organization's,
 * connected with no product asked: its own page comes next, with each
 * project, key or rule and the product that takes it.
 */
export function ConnectAccountDialog({
  labels,
}: {
  labels: {
    button: string
    title: string
    body: string
    area: string
    areas: Record<AccountArea, string>
    areaHints: Record<AccountArea, string>
    go: string
  }
}) {
  const id = useId()
  const [area, setArea] = useState<AccountArea>('costs')
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon aria-hidden />
          {labels.button}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-area`}>{labels.area}</Label>
            <NativeSelect
              id={`${id}-area`}
              value={area}
              onChange={(e) => setArea(e.target.value as AccountArea)}
              aria-describedby={`${id}-area-hint`}
            >
              <NativeSelectOption value="costs">{labels.areas.costs}</NativeSelectOption>
              <NativeSelectOption value="money">{labels.areas.money}</NativeSelectOption>
            </NativeSelect>
            <p id={`${id}-area-hint`} className="text-xs text-muted-foreground">
              {labels.areaHints[area]}
            </p>
          </div>
          <Button asChild className="self-end">
            <Link
              href={
                area === 'costs'
                  ? '/settings/integrations/new'
                  : '/settings/integrations/new?area=money'
              }
            >
              {labels.go}
            </Link>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
