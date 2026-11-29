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
 * "Connect an account": the account belongs to the organization, but it is
 * connected from the product it starts serving, which then marks its part.
 * So the dialog asks what kind and for which product, and opens that
 * product's screen, where the key is typed and the part chosen.
 */
export function ConnectAccountDialog({
  products,
  labels,
}: {
  products: { slug: string; name: string }[]
  labels: {
    button: string
    title: string
    body: string
    area: string
    areas: Record<AccountArea, string>
    areaHints: Record<AccountArea, string>
    product: string
    productHint: string
    go: string
  }
}) {
  const id = useId()
  const [area, setArea] = useState<AccountArea>('costs')
  const [slug, setSlug] = useState(products[0]?.slug ?? '')
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" disabled={products.length === 0}>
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-product`}>{labels.product}</Label>
            <NativeSelect
              id={`${id}-product`}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              aria-describedby={`${id}-product-hint`}
            >
              {products.map((p) => (
                <NativeSelectOption key={p.slug} value={p.slug}>
                  {p.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p id={`${id}-product-hint`} className="text-xs text-muted-foreground">
              {labels.productHint}
            </p>
          </div>
          <Button asChild className="self-end">
            <Link href={`/p/${slug}/${area}/setup`}>{labels.go}</Link>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
