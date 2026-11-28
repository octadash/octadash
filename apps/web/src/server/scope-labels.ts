import { TOKEN_RESOURCES, type TokenResource } from '@octadash/db'
import { getTranslations } from 'next-intl/server'
import type { ScopeLabels } from '@/components/scope-picker'

/** The words of the access picker, for the AI apps page and the approval screen. */
export async function scopeLabels(): Promise<ScopeLabels> {
  const t = await getTranslations('apiTokens')
  return {
    access: t('access'),
    accessHint: t('accessHint'),
    presets: { read: t('presets.read'), setup: t('presets.setup'), full: t('presets.full') },
    presetHints: {
      read: t('presetHints.read'),
      setup: t('presetHints.setup'),
      full: t('presetHints.full'),
    },
    custom: t('custom'),
    adjust: t('adjust'),
    resource: t('resource'),
    level: t('level'),
    all: t('all'),
    levels: { none: t('levels.none'), read: t('levels.read'), write: t('levels.write') },
    delete: t('delete'),
    deleteHint: t('deleteHint'),
    resources: Object.fromEntries(TOKEN_RESOURCES.map((r) => [r, t(`resources.${r}`)])) as Record<
      TokenResource,
      string
    >,
  }
}
