import { ACCESS_AREAS, type Access, type AccessArea, listGroups, listProjects } from '@octadash/db'
import { services } from './context'

/**
 * What a form limits someone to: `null` for every product and every area, or
 * the products and groups ticked (or every product) with the areas ticked (or
 * every area), kept to the ones of this organization. `'pickProducts'` when
 * "only these" products has nothing ticked, `'pickAreas'` the same for areas.
 */
export async function accessFrom(
  orgId: string,
  formData: FormData,
): Promise<Access | null | 'pickProducts' | 'pickAreas'> {
  const someProducts = formData.get('access') === 'some'
  const someAreas = formData.get('areas') === 'some'
  if (!someProducts && !someAreas) return null
  let areas: AccessArea[] | null = null
  if (someAreas) {
    const ticked = formData.getAll('area').map(String)
    areas = ACCESS_AREAS.filter((a) => ticked.includes(a))
    if (areas.length === 0) return 'pickAreas'
  }
  if (!someProducts) return { projectIds: [], groupIds: [], allProducts: true, areas }
  const { db } = services()
  const [projects, groups] = await Promise.all([listProjects(db, orgId), listGroups(db, orgId)])
  const projectIds = formData
    .getAll('project')
    .map(String)
    .filter((id) => projects.some((p) => p.id === id))
  const groupIds = formData
    .getAll('group')
    .map(String)
    .filter((id) => groups.some((g) => g.id === id))
  if (projectIds.length === 0 && groupIds.length === 0) return 'pickProducts'
  return { projectIds, groupIds, areas }
}
