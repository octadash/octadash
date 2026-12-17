import { ACCESS_AREAS, type Access } from '@octadash/db'
import { getTranslations } from 'next-intl/server'
import type { AccessChoice, AccessLabels } from '@/components/access-fields'

type Role = 'owner' | 'admin' | 'member' | 'viewer'

/**
 * "All products", or the names of the groups and products someone is limited
 * to, then " · " and the areas they open when limited to some areas.
 */
export function seesText(
  role: Role,
  access: Access | null | undefined,
  names: Map<string, string>,
  areaNames: Record<string, string>,
  all: string,
  none: string,
  /** For someone who doesn't see every product: what stands for the ones they don't see. */
  hidden: string | null,
) {
  if (role === 'owner' || role === 'admin' || !access) return all
  const ids = [...access.groupIds, ...access.projectIds]
  const shown = ids.map((id) => names.get(id)).filter((name): name is string => !!name)
  if (hidden && shown.length < ids.length) shown.push(hidden)
  const products = access.allProducts ? all : shown.length > 0 ? shown.join(', ') : none
  if (!access.areas) return products
  return `${products} · ${access.areas.map((a) => areaNames[a] ?? a).join(', ')}`
}

/** A saved limit as the form's starting choice. */
export function choiceOf(access: Access | null | undefined): AccessChoice {
  if (!access) return { projectIds: null, groupIds: [], areas: null }
  return {
    projectIds: access.allProducts ? null : access.projectIds,
    groupIds: access.allProducts ? [] : access.groupIds,
    areas: access.areas ?? null,
  }
}

/** The labels of the products-and-areas fields, and each area's name. */
export async function accessLabels(): Promise<AccessLabels> {
  const [t, tRoot] = await Promise.all([getTranslations('members'), getTranslations()])
  const areaNames = Object.fromEntries(
    ACCESS_AREAS.map((a) => [
      a,
      a === 'security' || a === 'seo' ? tRoot(`${a}.title`) : tRoot(`areas.${a}.name`),
    ]),
  )
  return {
    areasLegend: t('access.areasLegend'),
    areasAll: t('access.areasAll'),
    areasSome: t('access.areasSome'),
    areaNames,
    legend: t('access.legend'),
    all: t('access.all'),
    some: t('access.some'),
    groups: t('access.groups'),
    products: t('access.products'),
    groupCount: { one: t('access.groupCountOne'), other: t('access.groupCountOther') },
    none: t('access.none'),
  }
}
