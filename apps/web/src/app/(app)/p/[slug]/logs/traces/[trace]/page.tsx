import { isTraceId } from '@octadash/db'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { loadTrace } from '@/server/traces'
import { getProjectBySlug } from '@/server/visible'
import { TraceView } from '@/views/trace'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('tracesArea')
  return { title: `${t('trace.title')} · Octadash` }
}

/** One trace: its waterfall, log lines and errors. `?at=` is when it happened, to read less. */
export default async function TracePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; trace: string }>
  searchParams: Search
}) {
  const { slug, trace: raw } = await params
  const { org, access } = await requireOrg()
  const { db, env } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) notFound()
  const traceId = raw.toLowerCase()
  const at = (await searchParams).at
  const around = typeof at === 'string' ? new Date(at) : undefined
  const data = isTraceId(traceId)
    ? await loadTrace(
        org.id,
        traceId,
        around && Number.isFinite(around.getTime()) ? around : undefined,
        access,
      ).catch(() => null)
    : null
  const product = { id: project.id, name: project.name, slug: project.slug }
  if (data) return <TraceView data={data} product={product} />
  const t = await getTranslations('tracesArea')
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="font-display text-lg font-semibold">{t('trace.missing.title')}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
        <p>{t('trace.missing.body', { days: env.OCTADASH_TRACE_RETENTION_DAYS })}</p>
        <Link
          href={`/p/${project.slug}/logs/traces`}
          className="text-brand underline underline-offset-4"
        >
          {t('trace.missing.back')}
        </Link>
      </CardContent>
    </Card>
  )
}
