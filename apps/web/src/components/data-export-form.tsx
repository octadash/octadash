'use client'

import { DownloadIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { EXPORT_KIND_NAMES, type ExportKindName } from '@/lib/export-kinds'

type Kind = ExportKindName

/**
 * Settings › Data export: pick what, which product and which days; the button
 * is a plain link to /api/v1/export, so the browser downloads the stream
 * itself and a big file never passes through the page.
 */
export function DataExportForm({
  products,
  kinds = EXPORT_KIND_NAMES,
  initial,
}: {
  products: { slug: string; name: string }[]
  /** The kinds this person's areas open (all of them for most people). */
  kinds?: readonly Kind[]
  initial: { kind: Kind; product: string; from: string; to: string; format: 'csv' | 'ndjson' }
}) {
  const t = useTranslations('dataExport')
  const id = useId()
  const [kind, setKind] = useState<Kind>(initial.kind)
  const [product, setProduct] = useState(initial.product)
  const [from, setFrom] = useState(initial.from)
  const [to, setTo] = useState(initial.to)
  const [format, setFormat] = useState(initial.format)

  const valid = Boolean(from && to && from <= to)
  const query = new URLSearchParams({ from, to, format })
  if (product) query.set('product', product)
  const href = `/api/v1/export/${kind}?${query}`

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-kind`}>{t('kind')}</Label>
          <NativeSelect
            id={`${id}-kind`}
            className="w-full"
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
            aria-describedby={`${id}-kind-help`}
          >
            {kinds.map((k) => (
              <NativeSelectOption key={k} value={k}>
                {t(`kinds.${k}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p id={`${id}-kind-help`} className="text-xs text-muted-foreground">
            {t(`kindHelp.${kind}`)}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-product`}>{t('product')}</Label>
          <NativeSelect
            id={`${id}-product`}
            className="w-full"
            value={product}
            onChange={(e) => setProduct(e.target.value)}
          >
            <NativeSelectOption value="">{t('allProducts')}</NativeSelectOption>
            {products.map((p) => (
              <NativeSelectOption key={p.slug} value={p.slug}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-from`}>{t('from')}</Label>
          <Input
            id={`${id}-from`}
            type="date"
            value={from}
            max={to}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-to`}>{t('to')}</Label>
          <Input
            id={`${id}-to`}
            type="date"
            value={to}
            min={from}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-format`}>{t('format')}</Label>
          <NativeSelect
            id={`${id}-format`}
            className="w-full"
            value={format}
            onChange={(e) => setFormat(e.target.value as 'csv' | 'ndjson')}
          >
            <NativeSelectOption value="csv">{t('csv')}</NativeSelectOption>
            <NativeSelectOption value="ndjson">{t('ndjson')}</NativeSelectOption>
          </NativeSelect>
        </div>
      </div>
      {!valid && (
        <p role="alert" className="text-sm text-destructive">
          {t('badPeriod')}
        </p>
      )}
      <div>
        {valid ? (
          <Button asChild>
            <a href={href} download>
              <DownloadIcon aria-hidden="true" />
              {t('download')}
            </a>
          </Button>
        ) : (
          <Button disabled>
            <DownloadIcon aria-hidden="true" />
            {t('download')}
          </Button>
        )}
      </div>
    </div>
  )
}
