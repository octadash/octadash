'use client'

import {
  SOURCE_MAP_TOOLS,
  type SourceMapTool,
  sourceMapEnv,
  sourceMapSnippet,
} from '@octadash/snippets'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState, useTransition } from 'react'
import { createSourceMapTokenAction } from '@/actions/source-maps'
import { CodeTabs } from './code-tabs'
import { InfoTip } from './info-tip'
import { Button } from './ui/button'

/** How the token shows on screen: the real one only goes to the clipboard. */
const MASKED = 'oct_••••••••••••••••'

/**
 * How the build uploads source maps: four variables (a token made here, once)
 * and the step for each tool. The code is the same the docs show.
 */
export function SourceMapsSetup({
  slug,
  ingestUrl,
  canCreate,
}: {
  slug: string
  ingestUrl: string
  /** Owners and admins make tokens. */
  canCreate: boolean
}) {
  const t = useTranslations('errorsSetup.sourceMaps')
  const [token, setToken] = useState<string>()
  const [error, setError] = useState(false)
  const [copied, setCopied] = useState(false)
  const [pending, start] = useTransition()
  const options = { ingestUrl, project: slug, tokenPlaceholder: MASKED }
  const tabs = SOURCE_MAP_TOOLS.map((tool: SourceMapTool) => {
    const snippet = sourceMapSnippet(tool, options)
    return {
      id: tool,
      label: t(`tools.${tool}`),
      file: snippet.file,
      code: snippet.install ? `${snippet.install}\n\n${snippet.code}` : snippet.code,
    }
  })
  // Shown with the token masked; Copy takes the real one.
  const shown = sourceMapEnv(canCreate ? options : { ingestUrl, project: slug })

  /** The four lines with a real token, made on the first copy and kept while the sheet is open. */
  const realText = async () => {
    const value = token ?? (await createSourceMapTokenAction(slug)).token
    setToken(value)
    return sourceMapEnv({ ingestUrl, project: slug, token: value })
  }

  const copy = () =>
    start(async () => {
      setError(false)
      try {
        if (!canCreate) {
          await navigator.clipboard.writeText(shown)
        } else if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
          // Safari only lets a copy wait for the server through a ClipboardItem promise.
          const text = realText()
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/plain': text.then((v) => new Blob([v], { type: 'text/plain' })),
            }),
          ])
          await text
        } else {
          await navigator.clipboard.writeText(await realText())
        }
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      } catch {
        setError(true)
      }
    })

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="flex items-center gap-1 text-sm font-medium">
          {t('envTitle')}
          <InfoTip label={t('infoLabel')} title={t('envTitle')}>
            {t('envInfo')}
          </InfoTip>
        </h3>
        <div className="flex flex-col items-start gap-2">
          <p className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
            {shown}
          </p>
          <Button type="button" variant="outline" disabled={pending} onClick={copy}>
            {copied ? (
              <CheckIcon data-icon="inline-start" aria-hidden />
            ) : (
              <CopyIcon data-icon="inline-start" aria-hidden />
            )}
            {copied ? t('copied') : t('copy')}
          </Button>
        </div>
        <p
          className="text-xs text-muted-foreground"
          role={error ? 'alert' : undefined}
          aria-live="polite"
        >
          {error
            ? token
              ? t('copyFailed')
              : t('tokenFailed')
            : !canCreate
              ? t('askManager')
              : token
                ? t('tokenOnce')
                : t('tokenHint')}
        </p>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('buildTitle')}</h3>
        <p className="text-xs text-muted-foreground">{t('buildHint')}</p>
        <CodeTabs tabs={tabs} label={t('tool')} copy={t('copy')} copied={t('copied')} />
      </section>
    </div>
  )
}
