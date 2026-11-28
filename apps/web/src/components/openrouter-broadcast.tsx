'use client'

import { useId, useState } from 'react'
import { CopyField } from './copy-field'
import { Label } from './ui/label'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

export interface BroadcastSource {
  id: string
  name: string
  endpoint: string
  headers: string
}

/**
 * What to paste in OpenRouter › Observability for AI cost with no code: the
 * endpoint and the headers with a source's key. With several sources, the
 * person picks whose key goes in; any of the product's keys works.
 */
export function OpenRouterBroadcastFields({
  sources,
  labels,
}: {
  sources: BroadcastSource[]
  labels: {
    source: string
    endpoint: string
    headers: string
    copy: string
    copied: string
  }
}) {
  const [id, setId] = useState(sources[0]?.id ?? '')
  const pick = useId()
  const current = sources.find((s) => s.id === id) ?? sources[0]
  if (!current) return null
  return (
    <div className="flex flex-col gap-3">
      {sources.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={pick}>{labels.source}</Label>
          <NativeSelect id={pick} value={current.id} onChange={(e) => setId(e.target.value)}>
            {sources.map((s) => (
              <NativeSelectOption key={s.id} value={s.id}>
                {s.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">{labels.endpoint}</span>
        <CopyField
          value={current.endpoint}
          label={labels.endpoint}
          copyLabel={labels.copy}
          copiedLabel={labels.copied}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">{labels.headers}</span>
        <CopyField
          value={current.headers}
          label={labels.headers}
          copyLabel={labels.copy}
          copiedLabel={labels.copied}
        />
      </div>
    </div>
  )
}
