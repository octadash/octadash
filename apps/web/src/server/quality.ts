import { dataQuality, listOrgSources, type ProductDataQuality, sourcesLastData } from '@octadash/db'
import { usageMonth } from '@octadash/queue'
import { type QualityFinding, qualityFindings, type SourceQuality } from '@/lib/quality'
import { services } from './context'
import { readIngestUsage } from './live'

export interface DataQualityReport {
  products: (ProductDataQuality & { name: string; slug: string })[]
  sources: SourceQuality[]
  findings: QualityFinding[]
  /** False when Valkey did not answer: invalid and refused counts are missing. */
  counts: boolean
  month: string
}

/**
 * Data quality of these products, for the page and the MCP alike: the
 * ClickHouse numbers, each source's last data and this month's ingest counts,
 * and what is worth fixing. The caller has already limited the products to
 * the ones the person or token may see.
 */
export async function loadDataQuality(
  orgId: string,
  products: { id: string; name: string; slug: string }[],
  now = new Date(),
): Promise<DataQualityReport> {
  const { db, clickhouse } = services()
  const ids = products.map((p) => p.id)
  const month = usageMonth(now)
  const [quality, allSources, lastData, usage] = await Promise.all([
    dataQuality(clickhouse, orgId, ids, now),
    listOrgSources(db, orgId),
    sourcesLastData(clickhouse, orgId, ids, new Date(now.getTime() - 30 * 86_400_000)),
    readIngestUsage(orgId, month),
  ])
  const sources: SourceQuality[] = allSources
    .filter((s) => ids.includes(s.project_id))
    .map((s) => {
      const counts = usage?.bySource[s.id]
      return {
        id: s.id,
        projectId: s.project_id,
        name: s.name,
        last: lastData.get(s.id)?.any ?? null,
        invalid: counts?.invalid ?? 0,
        overRate: counts?.rate_limited ?? 0,
        overQuota: counts?.over_quota ?? 0,
      }
    })
  const byId = new Map(products.map((p) => [p.id, p]))
  return {
    products: quality.map((q) => ({
      ...q,
      name: byId.get(q.projectId)?.name ?? '',
      slug: byId.get(q.projectId)?.slug ?? '',
    })),
    sources,
    findings: qualityFindings(quality, sources, now),
    counts: usage !== null,
    month,
  }
}
