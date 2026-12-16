import { getProjectBySlug } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { canOperate, sees, signedInOrg } from '@/server/session'
import { filesOf, importPlausible, MAX_IMPORT_BYTES } from '@/server/traffic-import'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * "Import history" on Set up Traffic: a Plausible export (its zip, or its CSV
 * files) for one product. Anyone but a viewer, as goals. Answers the import,
 * or `{ problem }` for the dialog to explain.
 */
export async function POST(request: Request) {
  const signed = await signedInOrg()
  if (signed instanceof Response) return signed
  const { org, access, viewer } = signed
  if (!canOperate(org.role)) return new Response(null, { status: 403 })

  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > MAX_IMPORT_BYTES) {
    return Response.json({ problem: { kind: 'too_big' } }, { status: 413 })
  }
  const form = await request.formData().catch(() => null)
  if (!form) return Response.json({ problem: { kind: 'empty' } }, { status: 400 })
  const slug = String(form.get('slug') ?? '')
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project || !sees(access, project.id)) return new Response(null, { status: 404 })

  const uploads = form.getAll('file').filter((f): f is File => f instanceof File && f.size > 0)
  if (uploads.reduce((n, f) => n + f.size, 0) > MAX_IMPORT_BYTES) {
    return Response.json({ problem: { kind: 'too_big' } }, { status: 413 })
  }
  let files: { name: string; text: string }[]
  try {
    files = filesOf(
      await Promise.all(
        uploads.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
      ),
    )
  } catch {
    return Response.json({ problem: { kind: 'zip' } }, { status: 400 })
  }
  const outcome = await importPlausible({
    orgId: org.id,
    projectId: project.id,
    fileName: uploads.map((f) => f.name).join(', '),
    files,
    by: viewer.user.name?.trim() || viewer.user.email,
  })
  if (!outcome.ok) return Response.json({ problem: outcome.problem }, { status: 400 })
  await audit(
    'import_traffic',
    { id: outcome.import.id, name: outcome.import.fileName, projectId: project.id },
    {
      tool: 'plausible',
      firstDay: outcome.import.firstDay,
      lastDay: outcome.import.lastDay,
      pageviews: outcome.import.pageviews,
    },
  )
  revalidatePath(`/p/${project.slug}/traffic`, 'layout')
  revalidatePath('/all/traffic')
  return Response.json({ import: outcome.import, skippedDays: outcome.skippedDays })
}
