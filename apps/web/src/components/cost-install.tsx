'use client'

import { COST_TABS, type CostTab, costSnippet } from '@octadash/snippets/costs'
import { useId, useState } from 'react'
import { CopyField } from './copy-field'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'

/**
 * The code that reports what one use cost (`$cost`), per language, with the
 * source's key filled in. The same code as the docs.
 */
export function CostInstall({
  ingestUrl,
  sources,
  labels,
}: {
  ingestUrl: string
  sources: { id: string; name: string; publicKey: string }[]
  labels: {
    code: string
    source: string
    copy: string
    copied: string
    tabs: Record<CostTab, string>
  }
}) {
  const [tab, setTab] = useState<CostTab>('node')
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? '')
  const selectId = useId()
  const source = sources.find((s) => s.id === sourceId) ?? sources[0]
  if (!source) return null
  return (
    <div className="flex flex-col gap-2">
      {sources.length > 1 && (
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={selectId} className="font-medium">
            {labels.source}
          </label>
          <NativeSelect
            id={selectId}
            value={source.id}
            onChange={(e) => setSourceId(e.target.value)}
            className="w-fit"
          >
            {sources.map((s) => (
              <NativeSelectOption key={s.id} value={s.id}>
                {s.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      )}
      <Tabs value={tab} onValueChange={(v) => setTab(v as CostTab)} className="gap-2">
        <TabsList
          aria-label={labels.code}
          className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto"
        >
          {COST_TABS.map((p) => (
            <TabsTrigger key={p} value={p} className="h-8 flex-none px-2.5">
              {labels.tabs[p]}
            </TabsTrigger>
          ))}
        </TabsList>
        {COST_TABS.map((p) => (
          <TabsContent key={p} value={p}>
            <CopyField
              value={costSnippet(p, { ingestUrl, publicKey: source.publicKey })}
              label={labels.code}
              copyLabel={labels.copy}
              copiedLabel={labels.copied}
              multiline
            />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  )
}
