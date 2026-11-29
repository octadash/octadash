'use client'

import {
  SOURCE_MAP_TOOLS,
  type SourceMapTool,
  sourceMapEnv,
  sourceMapSnippet,
} from '@octadash/snippets'
import { KeyRoundIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState, useTransition } from 'react'
import { createSourceMapTokenAction } from '@/actions/source-maps'
import { CodeTabs } from './code-tabs'
import { CopyField } from './copy-field'
import { InfoTip } from './info-tip'
import { Button } from './ui/button'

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
  const [pending, start] = useTransition()
  const options = { ingestUrl, project: slug, ...(token ? { token } : {}) }
  const tabs = SOURCE_MAP_TOOLS.map((tool: SourceMapTool) => {
    const snippet = sourceMapSnippet(tool, options)
    return {
      id: tool,
      label: t(`tools.${tool}`),
      file: snippet.file,
      code: snippet.install ? `${snippet.install}\n\n${snippet.code}` : snippet.code,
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
        <CopyField
          value={sourceMapEnv(options)}
          label={t('envTitle')}
          copyLabel={t('copy')}
          copiedLabel={t('copied')}
          multiline
        />
        {token ? (
          <p className="text-xs text-muted-foreground">{t('tokenOnce')}</p>
        ) : canCreate ? (
          <div className="flex flex-col items-start gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  try {
                    setToken((await createSourceMapTokenAction(slug)).token)
                    setError(false)
                  } catch {
                    setError(true)
                  }
                })
              }
            >
              <KeyRoundIcon data-icon="inline-start" aria-hidden />
              {t('createToken')}
            </Button>
            <p className="text-xs text-muted-foreground" role={error ? 'alert' : undefined}>
              {error ? t('tokenFailed') : t('tokenHint')}
            </p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('askManager')}</p>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('buildTitle')}</h3>
        <p className="text-xs text-muted-foreground">{t('buildHint')}</p>
        <CodeTabs tabs={tabs} label={t('tool')} copy={t('copy')} copied={t('copied')} />
      </section>
    </div>
  )
}
