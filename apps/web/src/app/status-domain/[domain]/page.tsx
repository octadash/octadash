import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { StatusRefresh } from '@/components/status-refresh'
import { services } from '@/server/context'
import { loadPublicStatus } from '@/server/status-page'
import { StatusPageView } from '@/views/status-page'

export const dynamic = 'force-dynamic'

const load = async (domain: string) =>
  loadPublicStatus({ domain: decodeURIComponent(domain).toLowerCase() })

export async function generateMetadata({
  params,
}: {
  params: Promise<{ domain: string }>
}): Promise<Metadata> {
  const status = await load((await params).domain)
  return status
    ? { title: status.title, description: status.intro ?? undefined }
    : { robots: { index: false, follow: false } }
}

/**
 * A status page on the owner's own domain: `src/proxy.ts` sends the root of
 * any host other than the panel's here. A host with no published page goes to
 * the panel.
 */
export default async function StatusDomainPage({
  params,
}: {
  params: Promise<{ domain: string }>
}) {
  const status = await load((await params).domain)
  if (!status) redirect(services().env.OCTADASH_URL)
  return (
    <>
      <StatusRefresh />
      <StatusPageView status={status} />
    </>
  )
}
