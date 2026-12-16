import type { ClickHouseMigration } from '../migrate'

/**
 * Traffic history brought from another tool (Plausible's CSV export), by day:
 * the totals (`kind` total) and one row per page, entry page, exit page,
 * source, country, device, browser, system and event of each day. Traffic
 * adds them to its own numbers for the days before the product's first page
 * view, while nothing but products filters the page (the export has no
 * visits to filter). `raw` keeps the whole line as it came, so the columns no
 * screen reads yet (regions, cities, versions) are not lost. Deleting the
 * import deletes its rows.
 */
export const migration: ClickHouseMigration = {
  name: '0029_imported_traffic',
  statements: [
    `CREATE TABLE IF NOT EXISTS imported_traffic (
      org_id UUID,
      project_id UUID,
      import_id UUID,
      day Date,
      kind LowCardinality(String),
      value String,
      referrer_host String,
      utm_source String,
      utm_medium String,
      utm_campaign String,
      visitors UInt64,
      pageviews UInt64,
      visits UInt64,
      bounces UInt64,
      duration UInt64,
      events UInt64,
      raw String CODEC(ZSTD(3))
    )
    ENGINE = MergeTree
    ORDER BY (org_id, project_id, kind, day)`,
  ],
}
