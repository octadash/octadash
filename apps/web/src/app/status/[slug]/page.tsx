import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { StatusRefresh } from '@/components/status-refresh'
import { getViewer, listMemberships } from '@/server/session'
import { loadPublicStatus, type PublicStatus } from '@/server/status-page'
import { StatusPageView } from '@/views/status-page'

export const dynamic = 'force-dynamic'

/** A published page for anyone; a draft only for members of its organization. */
async function find(slug: string): Promise<PublicStatus | null> {
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) return null
  const status = await loadPublicStatus({ slug })
  if (status) return status
  const viewer = await getViewer().catch(() => null)
  if (!viewer) return null
  const orgs = await listMemberships(viewer.user.id)
  return loadPublicStatus({ slug }, { unpublished: true, orgIds: orgs.map((o) => o.id) })
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const status = await find((await params).slug)
  if (!status) return { robots: { index: false, follow: false } }
  return {
    title: status.title,
    description: status.intro ?? undefined,
    robots: status.published ? undefined : { index: false, follow: false },
  }
}

/** Public status page at `/status/<slug>`: no sign-in, read only. */
export default async function StatusPage({ params }: { params: Promise<{ slug: string }> }) {
  const status = await find((await params).slug)
  if (!status) notFound()
  return (
    <>
      <StatusRefresh />
      <StatusPageView status={status} />
    </>
  )
}
