import { DEFAULT_MODELS } from '@octadash/integrations'
import { CircleCheckIcon, CircleOffIcon, SparklesIcon } from 'lucide-react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { AiDialog, type AiDialogLabels, DeleteAiDialog, TestAiButton } from '@/components/ai-forms'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { usdMicros } from '@/lib/ai-money'
import { loadAiSettings } from '@/server/ai-explain'
import { canManage, requireWholeOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ai')
  return { title: t('title') }
}

/**
 * Settings › AI (owners and admins): the organization's own AI provider, used
 * to explain emergencies. Octadash has no AI account; the key is the
 * organization's, kept encrypted, and nothing is sent until it is turned on.
 */
export default async function AiSettingsPage() {
  const { org } = await requireWholeOrg()
  if (!canManage(org.role)) redirect('/settings/general')
  const [ai, t, tc, locale] = await Promise.all([
    loadAiSettings(org.id),
    getTranslations('ai'),
    getTranslations('common'),
    getLocale(),
  ])
  const providers = {
    anthropic: t('providers.anthropic'),
    openai: t('providers.openai'),
    openrouter: t('providers.openrouter'),
  }
  const labels: AiDialogLabels = {
    title: ai.configured ? t('editTitle') : t('setUpTitle'),
    intro: t('dialogIntro'),
    provider: t('provider'),
    providers,
    model: t('model'),
    modelHint: t('modelHint'),
    modelInfo: { label: t('modelInfoLabel'), body: t('modelInfo') },
    key: t('key'),
    keyHint: {
      anthropic: t('keyHint.anthropic'),
      openai: t('keyHint.openai'),
      openrouter: t('keyHint.openrouter'),
    },
    keyKeep: t('keyKeep'),
    keyInfo: { label: t('keyInfoLabel'), body: t('keyInfo') },
    enabled: t('enabled'),
    enabledHint: t('enabledHint'),
    save: t('save'),
    cancel: tc('cancel'),
  }

  if (!ai.configured) {
    return (
      <div className="flex max-w-3xl flex-col gap-6">
        <SettingsHeader title={t('title')} intro={t('intro')} />
        <Empty className="rounded-xl border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SparklesIcon />
            </EmptyMedia>
            <EmptyTitle>{t('emptyTitle')}</EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <ul className="flex list-disc flex-col gap-1 ps-5 text-start text-sm text-muted-foreground">
              <li>{t('rules.evidence')}</li>
              <li>{t('rules.never')}</li>
              <li>{t('rules.cost')}</li>
            </ul>
            <AiDialog
              trigger={<Button>{t('setUp')}</Button>}
              defaults={DEFAULT_MODELS}
              labels={labels}
            />
          </EmptyContent>
        </Empty>
      </div>
    )
  }

  const status = ai.enabled ? (
    <Badge variant="outline" className="gap-1">
      <CircleCheckIcon className="size-3.5 text-ok" aria-hidden />
      {t('statusOn')}
    </Badge>
  ) : (
    <Badge variant="outline" className="gap-1">
      <CircleOffIcon className="size-3.5 text-muted-foreground" aria-hidden />
      {t('statusOff')}
    </Badge>
  )

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader
        title={t('title')}
        intro={t('intro')}
        action={
          <AiDialog
            trigger={<Button variant="outline">{t('edit')}</Button>}
            values={{ provider: ai.provider, model: ai.model, enabled: ai.enabled }}
            defaults={DEFAULT_MODELS}
            labels={labels}
          />
        }
      />

      <SettingsCard title={t('providerTitle')}>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[max-content_1fr]">
          <dt className="text-muted-foreground">{t('state')}</dt>
          <dd>{status}</dd>
          <dt className="text-muted-foreground">{t('provider')}</dt>
          <dd>{providers[ai.provider]}</dd>
          <dt className="text-muted-foreground">{t('model')}</dt>
          <dd className="font-mono text-xs break-all">{ai.model}</dd>
          <dt className="text-muted-foreground">{t('key')}</dt>
          <dd>{t('keySaved')}</dd>
          <dt className="text-muted-foreground">{t('month')}</dt>
          <dd>
            {t('monthValue', {
              count: ai.month.count,
              cost: usdMicros(ai.month.costMicros, locale),
            })}
          </dd>
        </dl>
        <p className="text-sm text-muted-foreground">{ai.enabled ? t('onBody') : t('offBody')}</p>
        <TestAiButton label={t('test')} />
      </SettingsCard>

      <SettingsCard title={t('rulesTitle')}>
        <ul className="flex list-disc flex-col gap-1 ps-5 text-sm text-muted-foreground">
          <li>{t('rules.evidence')}</li>
          <li>{t('rules.sent')}</li>
          <li>{t('rules.never')}</li>
          <li>{t('rules.cost')}</li>
        </ul>
      </SettingsCard>

      <DeleteAiDialog
        labels={{
          trigger: t('remove'),
          title: t('removeTitle'),
          body: t('removeBody'),
          cancel: tc('cancel'),
        }}
      />
    </div>
  )
}
