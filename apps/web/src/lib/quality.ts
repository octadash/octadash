import type { ProductDataQuality, QualityKind } from '@octadash/db'

/**
 * What Data quality points out, from the numbers ClickHouse and the ingest
 * counts give. Each finding names a product (or a source of it), what is
 * wrong, and has words under `quality.findings.<kind>` (title and how to fix).
 */
export const QUALITY_FINDINGS = [
  'slow_queue',
  'missing_property',
  'refused',
  'kind_stopped',
  'test_data',
  'duplicates',
  'invalid',
  'clock_ahead',
  'late',
  'never_sent',
] as const
export type QualityFindingKind = (typeof QUALITY_FINDINGS)[number]
export type QualitySeverity = 'high' | 'medium' | 'low'

export const QUALITY_SEVERITY: Record<QualityFindingKind, QualitySeverity> = {
  slow_queue: 'high',
  missing_property: 'high',
  refused: 'high',
  kind_stopped: 'medium',
  test_data: 'medium',
  duplicates: 'medium',
  invalid: 'medium',
  clock_ahead: 'low',
  late: 'low',
  never_sent: 'low',
}

export interface QualityFinding {
  kind: QualityFindingKind
  severity: QualitySeverity
  projectId: string
  /** The source, for findings about one source. */
  sourceId?: string
  /** What fills the words: counts, names, seconds. */
  values: Record<string, string | number>
}

/** One source with what the ingest counted for it this month. */
export interface SourceQuality {
  id: string
  projectId: string
  name: string
  /** Newest data of any kind; null when it never sent. */
  last: Date | null
  /** Requests refused as invalid (400 or 413) this month. */
  invalid: number
  /** Items refused this month: over its rate, or the organization over its quota. */
  overRate: number
  overQuota: number
}

/** The kinds whose silence means something: no errors is good news, no events is not. */
const WATCHED: QualityKind[] = ['pageview', 'event', 'log', 'span']

/** A kind silent this long, after sending in the last 30 days, has stopped. */
export const STOPPED_AFTER_MS = 86_400_000
/** Duplicates worth pointing out: this share of the day's events, and at least this many. */
export const DUPLICATE_SHARE = 0.01
export const DUPLICATE_LEAST = 10
/** Events dated ahead of their arrival worth pointing out. */
export const AHEAD_LEAST = 10
/** Share of late events worth pointing out. */
export const LATE_SHARE = 0.05
/** The queue inside Octadash is behind past this many seconds (95th percentile). */
export const SLOW_QUEUE_SECONDS = 60

export function qualityFindings(
  products: ProductDataQuality[],
  sources: SourceQuality[],
  now: Date,
): QualityFinding[] {
  const out: QualityFinding[] = []
  const add = (
    kind: QualityFindingKind,
    projectId: string,
    values: QualityFinding['values'],
    sourceId?: string,
  ) => out.push({ kind, severity: QUALITY_SEVERITY[kind], projectId, sourceId, values })

  for (const p of products) {
    const d = p.delay
    if (d.queueP95 !== null && d.queueP95 > SLOW_QUEUE_SECONDS) {
      add('slow_queue', p.projectId, { seconds: Math.round(d.queueP95) })
    }
    for (const m of p.missing) {
      add('missing_property', p.projectId, {
        event: m.event,
        property: m.property,
        before: Math.round(m.before * 100),
        now: Math.round(m.now * 100),
      })
    }
    for (const kind of WATCHED) {
      const last = p.coverage[kind].last
      if (last && now.getTime() - last.getTime() > STOPPED_AFTER_MS) {
        add('kind_stopped', p.projectId, { what: kind, since: last.toISOString() })
      }
    }
    for (const row of p.testData) {
      add('test_data', p.projectId, { where: row.where, value: row.value, items: row.items })
    }
    if (p.duplicates >= DUPLICATE_LEAST && p.duplicates >= DUPLICATE_SHARE * d.events) {
      add('duplicates', p.projectId, {
        items: p.duplicates,
        percent: d.events > 0 ? Math.round((p.duplicates / d.events) * 1000) / 10 : 0,
      })
    }
    if (d.future >= AHEAD_LEAST) add('clock_ahead', p.projectId, { items: d.future })
    if (d.events > 0 && d.late >= LATE_SHARE * d.events) {
      add('late', p.projectId, {
        items: d.late,
        percent: Math.round((d.late / d.events) * 1000) / 10,
      })
    }
  }
  for (const s of sources) {
    if (s.overRate + s.overQuota > 0) {
      add(
        'refused',
        s.projectId,
        { source: s.name, overRate: s.overRate, overQuota: s.overQuota },
        s.id,
      )
    }
    if (s.invalid > 0) add('invalid', s.projectId, { source: s.name, requests: s.invalid }, s.id)
    if (!s.last) add('never_sent', s.projectId, { source: s.name }, s.id)
  }
  const rank = { high: 0, medium: 1, low: 2 }
  return out.sort((a, b) => rank[a.severity] - rank[b.severity])
}
