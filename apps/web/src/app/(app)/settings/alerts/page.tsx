import { getOrganizationSettings, getSummarySettings, listChannels } from '@octadash/db'
import { ChevronDownIcon } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { RulesList } from '@/components/rules-list'
import { RunbooksCard } from '@/components/runbooks-card'
import { SettingsHeader } from '@/components/settings-page'
import { SummaryForm } from '@/components/summary-form'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { services } from '@/server/context'
import { canManage, requireWholeOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

/**
 * Settings › Alert rules: the daily summary, then the organization's rules,
 * grouped by area. "Rules for" goes to one product's own rules, on that
 * product's settings.
 */
export default async function AlertsPage() {
  const { org } = await requireWholeOrg()
  const { db } = services()
  const [t, products, summary, settings, channels, locale] = await Promise.all([
    getTranslations('alerts'),
    listProjects(db, org.id),
    getSummarySettings(db, org.id),
    getOrganizationSettings(db, org.id),
    listChannels(db, org.id),
    getLocale(),
  ])
  const hour = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })
  const hours = Array.from({ length: 24 }, (_, h) => hour.format(new Date(Date.UTC(2026, 0, 1, h))))
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader
        title={t('title')}
        intro={t('intro')}
        action={
          products.length > 0 && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t('rulesFor')}</span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    {t('allProducts')}
                    <ChevronDownIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-auto">
                  <DropdownMenuItem asChild>
                    <Link href="/settings/alerts" aria-current="page">
                      {t('allProducts')}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs text-muted-foreground">
                    {t('oneProduct')}
                  </DropdownMenuLabel>
                  {products.map((product) => (
                    <DropdownMenuItem key={product.id} asChild>
                      <Link href={`/p/${product.slug}/settings/rules`}>{product.name}</Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        }
      />
      <SummaryForm
        summary={summary}
        channels={channels.filter((c) => c.enabled).map((c) => ({ id: c.id, name: c.name }))}
        hours={hours}
        canEdit={canManage(org.role)}
        labels={{
          title: t('summary.title'),
          body: t('summary.body'),
          info: {
            label: t('about', { name: t('summary.title') }),
            title: t('summary.title'),
            body: t('summary.info'),
          },
          enabled: t('summary.enabled'),
          hour: t('summary.hour'),
          zone: t('summary.zone', { zone: settings.timeZone }),
          sendTo: t('sendTo'),
          allChannels: t('allChannels'),
          channelsCount: t('channelsCount'),
          noChannels: t('summary.noChannels'),
          saved: t('saved'),
        }}
      />
      <RulesList orgId={org.id} canEdit={canManage(org.role)} />
      <RunbooksCard orgId={org.id} canEdit={canManage(org.role)} />
    </div>
  )
}
