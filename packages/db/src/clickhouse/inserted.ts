/**
 * The rows with `inserted_at`: when Octadash wrote them (migration 0024).
 * Continuous export reads what was written since its last run by this
 * column, so every insert into an exported table goes through here. One
 * insert shares one time; a retried batch takes a new one, and its
 * deduplication token keeps ClickHouse from writing it twice.
 */
export function stamped<T extends object>(rows: T[], at = new Date()) {
  // Same text as toClickHouseTime, kept here so events.ts can import this file.
  const inserted_at = at.toISOString().replace('T', ' ').replace('Z', '')
  return rows.map((row) => ({ ...row, inserted_at }))
}
