import { OCTADASH_COMMIT, OCTADASH_VERSION } from '@octadash/core'
import { listOrgMonitors } from '@octadash/db'
import { getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { AppSidebar } from '@/components/app-sidebar'
import { CanActProvider } from '@/components/can-act'
import { EmergencyStrip } from '@/components/emergency-strip'
import { HeaderScope } from '@/components/header-scope'
import { LiveRefresh } from '@/components/live-refresh'
import { LocaleSwitcher } from '@/components/locale-switcher'
import { NavigationMain } from '@/components/navigation-progress'
import { OrgSwitcher } from '@/components/org-switcher'
import { ProductPicker } from '@/components/product-picker'
import { TwoStepGate } from '@/components/two-step-gate'
import { UserMenu } from '@/components/user-menu'
import { AREA_ITEMS } from '@/lib/areas'
import { worstStatus } from '@/lib/monitors'
import { CHANGELOG_URL, versionLabel } from '@/lib/updates'
import { services } from '@/server/context'
import { loadStrip } from '@/server/emergency-strip'
import { canManage, canOperate, isOwner, requireOrg } from '@/server/session'
import { updateInfo } from '@/server/updates'
import { listGroups, listProjects } from '@/server/visible'

export const dynamic = 'force-dynamic'

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { org, orgs, user, access, areas, needsTwoStep } = await requireOrg()
  if (needsTwoStep) return <TwoStepGate userId={user.id} orgName={org.name} />
  const { db } = services()
  const [projects, monitors, groups, strip, t] = await Promise.all([
    listProjects(db, org.id),
    listOrgMonitors(db, org.id),
    listGroups(db, org.id),
    loadStrip(org.id, user.id, canManage(org.role), new Date(), false, access, isOwner(org.role)),
    getTranslations(),
  ])
  // The dot next to each product: the worst state among its running monitors.
  const statusOf = (projectId: string) =>
    worstStatus(
      monitors.filter((m) => m.project_id === projectId && !m.paused).map((m) => m.status),
    )
  // A group's dot: the worst among its products' monitors.
  const statusOfGroup = (projectIds: string[]) =>
    worstStatus(
      monitors.filter((m) => projectIds.includes(m.project_id) && !m.paused).map((m) => m.status),
    )
  // Owners and admins are the ones who update the install.
  const update = canManage(org.role) ? updateInfo() : null
  const areaLabels = Object.fromEntries(
    AREA_ITEMS.map((area) => [area.id, t(`areas.${area.id}.name`)]),
  ) as Record<(typeof AREA_ITEMS)[number]['id'], string>

  return (
    <CanActProvider value={canOperate(org.role)}>
      <div className="flex min-h-dvh flex-col">
        {/* On top of every screen, whatever the product picker shows. */}
        <EmergencyStrip data={strip} />
        <div className="flex flex-1 flex-col md:flex-row">
          <AppSidebar
            opens={areas}
            labels={{
              nav: t('nav.label'),
              overview: t('areas.overview.name'),
              productSettings: t('nav.productSettings'),
              groupSettings: t('nav.groupSettings'),
              octadashSettings: t('nav.octadashSettings'),
              areas: areaLabels,
              result: t('result.title'),
              security: t('security.title'),
              seo: t('seo.title'),
              incidents: t('incidents.title'),
              email: t('email.title'),
              quality: t('quality.title'),
            }}
            version={{
              label: versionLabel(OCTADASH_VERSION, OCTADASH_COMMIT),
              title: t('update.version', {
                version: OCTADASH_VERSION,
                commit: OCTADASH_COMMIT.slice(0, 7) || '–',
              }),
            }}
            update={
              update && {
                label: t('update.label'),
                detail:
                  update.kind === 'release'
                    ? t('update.release', { version: update.latest })
                    : t('update.edge'),
                href: CHANGELOG_URL,
              }
            }
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3 md:px-8">
              <HeaderScope
                labels={{
                  org: org.name,
                  settings: t('nav.octadashSettings'),
                  trail: t('settings.trail'),
                }}
              >
                <ProductPicker
                  products={projects.map((p) => ({
                    id: p.id,
                    slug: p.slug,
                    name: p.name,
                    status: statusOf(p.id),
                  }))}
                  groups={groups.map((g) => ({
                    slug: g.slug,
                    name: g.name,
                    status: statusOfGroup(g.project_ids),
                    members: projects
                      .filter((p) => g.project_ids.includes(p.id))
                      .map((p) => p.name)
                      .join(', '),
                  }))}
                  canCreate={canManage(org.role)}
                  labels={{
                    label: t('picker.label'),
                    all: t('picker.all'),
                    search: t('picker.search'),
                    none: t('picker.none'),
                    new: t('picker.new'),
                    groups: t('picker.groups'),
                    products: t('picker.products'),
                    newGroup: t('picker.newGroup'),
                  }}
                  newGroupLabels={{
                    title: t('groups.newTitle'),
                    intro: t('groups.newIntro'),
                    cancel: t('common.cancel'),
                    create: t('groups.create'),
                  }}
                  groupFormLabels={{
                    name: t('groups.name'),
                    placeholder: t('groups.placeholder'),
                    products: t('groups.products'),
                    search: t('picker.search'),
                    none: t('picker.none'),
                    selected: t('groups.selected', { count: '#' }),
                  }}
                  newProductLabels={{
                    title: t('newProduct.title'),
                    intro: t('newProduct.intro'),
                    name: t('projects.name'),
                    placeholder: t('newProduct.placeholder'),
                    cancel: t('common.cancel'),
                    create: t('projects.create'),
                  }}
                />
              </HeaderScope>
              <div className="ml-auto flex items-center gap-2">
                {orgs.length > 1 && (
                  <OrgSwitcher
                    key={org.id}
                    current={{ id: org.id, name: org.name }}
                    orgs={orgs.map((o) => ({ id: o.id, name: o.name }))}
                    label={t('common.organization')}
                  />
                )}
                <LocaleSwitcher />
                <UserMenu
                  name={user.name}
                  email={user.email}
                  labels={{
                    account: t('common.account'),
                    members: t('common.members'),
                    profile: t('settings.profile'),
                    settings: t('nav.octadashSettings'),
                    signOut: t('common.signOut'),
                  }}
                />
              </div>
            </header>
            <NavigationMain
              className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-6 px-4 py-8 md:px-8"
              loadingLabel={t('nav.loading')}
            >
              {children}
            </NavigationMain>
          </div>
        </div>
        <LiveRefresh />
      </div>
    </CanActProvider>
  )
}
