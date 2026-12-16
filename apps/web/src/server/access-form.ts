import { type Access, listGroups, listProjects } from '@octadash/db'
import { services } from './context'

/**
 * The products a form limits someone to: `null` for every product, or the
 * products and groups ticked, kept to the ones of this organization.
 * `undefined` when "only these" has nothing ticked.
 */
export async function accessFrom(
  orgId: string,
  formData: FormData,
): Promise<Access | null | undefined> {
  if (formData.get('access') !== 'some') return null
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
  if (projectIds.length === 0 && groupIds.length === 0) return undefined
  return { projectIds, groupIds }
}
