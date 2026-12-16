import { getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { SettingsNav } from '@/components/settings-nav'
import { StorageBanner } from '@/components/storage-banner'
import { WatcherBanner } from '@/components/watcher-banner'
import { canManage, isOwner, requireOrg } from '@/server/session'

/** Settings: a grouped menu on the left, the page on the right. */
export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const [{ org, access }, t] = await Promise.all([requireOrg(), getTranslations('settings')])
  const owner = isOwner(org.role)
  const manager = canManage(org.role)
  // A member limited to some products sees only what is theirs: the members
  // list, the export of their products and their own profile.
  const limited = access !== null
  const whole = <T,>(items: T[]) => (limited ? [] : items)
  return (
    <div className="flex flex-col gap-8 md:flex-row">
      <SettingsNav
        labels={{ nav: t('nav'), search: t('search'), none: t('none') }}
        sections={[
          {
            title: t('sections.organization'),
            items: [
              ...whole([
                { href: '/settings/general', label: t('general'), keywords: t('generalKeywords') },
              ]),
              { href: '/settings/members', label: t('members'), keywords: t('membersKeywords') },
              ...whole([
                ...(canManage(org.role)
                  ? [{ href: '/settings/sso', label: t('sso'), keywords: t('ssoKeywords') }]
                  : []),
                { href: '/settings/groups', label: t('productGroups') },
                {
                  href: '/settings/integrations',
                  label: t('integrations'),
                  keywords: t('integrationsKeywords'),
                },
                ...(manager
                  ? [{ href: '/settings/ai', label: t('ai'), keywords: t('aiKeywords') }]
                  : []),
                {
                  href: '/settings/api-tokens',
                  label: t('apiTokens'),
                  keywords: t('apiTokensKeywords'),
                },
              ]),
              {
                href: '/settings/export',
                label: t('dataExport'),
                keywords: t('dataExportKeywords'),
              },
              ...whole([
                {
                  href: '/settings/usage',
                  label: t('usageLimits'),
                  keywords: t('usageLimitsKeywords'),
                },
              ]),
              ...whole(
                manager
                  ? [
                      {
                        href: '/settings/audit',
                        label: t('auditLog'),
                        keywords: t('auditLogKeywords'),
                      },
                    ]
                  : [],
              ),
            ],
          },
          ...whole([
            {
              title: t('sections.alerts'),
              items: [
                {
                  href: '/settings/channels',
                  label: t('channels'),
                  keywords: t('channelsKeywords'),
                },
                { href: '/settings/alerts', label: t('alerts') },
                { href: '/settings/on-call', label: t('onCall'), keywords: t('onCallKeywords') },
                {
                  href: '/settings/maintenance',
                  label: t('maintenance'),
                  keywords: t('maintenanceKeywords'),
                },
                {
                  href: '/settings/status-pages',
                  label: t('statusPages'),
                  keywords: t('statusPagesKeywords'),
                },
              ],
            },
          ]),
          ...(owner
            ? [
                {
                  title: t('sections.install'),
                  note: t('ownerOnly'),
                  items: [
                    { href: '/settings/watcher', label: t('watcher') },
                    {
                      href: '/settings/locations',
                      label: t('locations'),
                      keywords: t('locationsKeywords'),
                    },
                    {
                      href: '/settings/storage',
                      label: t('storage'),
                      keywords: t('storageKeywords'),
                    },
                    { href: '/settings/organizations', label: t('organizations') },
                  ],
                },
              ]
            : []),
          {
            title: t('sections.you'),
            items: [
              { href: '/settings/profile', label: t('profile'), keywords: t('profileKeywords') },
              {
                href: '/settings/notifications',
                label: t('notifications'),
                keywords: t('notificationsKeywords'),
              },
            ],
          },
        ]}
        footer={t('productNote')}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        <WatcherBanner />
        <StorageBanner />
        {children}
      </div>
    </div>
  )
}
