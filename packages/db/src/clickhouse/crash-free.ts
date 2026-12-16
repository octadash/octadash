import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'
import type { TrafficScope } from './traffic'

/**
 * Crash-free sessions of the mobile apps: every session the app SDK opened
 * (its events carry a `session_id`), and those that ended in a crash, a fatal
 * error the app did not handle with the same session in `extra.session_id`.
 * By app version, the one the person had (`$app_version` on the events).
 */
export interface CrashFreeVersion {
  /** "" when the app sends no version. */
  version: string
  sessions: number
  crashed: number
}

export interface CrashFree {
  sessions: number
  crashed: number
  /** Most sessions first, at most `versions`. */
  versions: CrashFreeVersion[]
}

export async function crashFreeSessions(
  client: ClickHouseClient,
  scope: TrafficScope,
  versions = 5,
): Promise<CrashFree> {
  const none: CrashFree = { sessions: 0, crashed: 0, versions: [] }
  if (scope.projectIds?.length === 0) return none
  const projects = scope.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''
  const result = await client.query({
    query: `
      WITH crashed AS (
        SELECT DISTINCT JSONExtractString(event, 'extra', 'session_id') AS session_id
        FROM errors
        WHERE org_id = {org:UUID} ${projects}
          AND timestamp >= {from:DateTime64(3, 'UTC')}
          AND timestamp < {to:DateTime64(3, 'UTC')} + toIntervalHour(1)
          AND level = 'fatal' AND handled = 0
          AND JSONExtractString(event, 'extra', 'session_id') != ''
      ),
      sessions AS (
        SELECT session_id, argMax(JSONExtractString(properties, '$app_version'), timestamp) AS version
        FROM events
        WHERE org_id = {org:UUID} ${projects}
          AND timestamp >= {from:DateTime64(3, 'UTC')}
          AND timestamp < {to:DateTime64(3, 'UTC')}
          AND session_id != ''
          AND JSONExtractString(properties, '$lib') = 'octadash-react-native'
        GROUP BY session_id
      )
      SELECT version, count() AS sessions, countIf(session_id IN (SELECT session_id FROM crashed)) AS crashed
      FROM sessions
      GROUP BY version
      ORDER BY sessions DESC`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds ?? [],
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ version: string; sessions: string; crashed: string }>()
  const all = rows.map((r) => ({
    version: r.version,
    sessions: Number(r.sessions),
    crashed: Number(r.crashed),
  }))
  return {
    sessions: all.reduce((n, r) => n + r.sessions, 0),
    crashed: all.reduce((n, r) => n + r.crashed, 0),
    versions: all.slice(0, versions),
  }
}

/** Share of sessions without a crash, 0 to 1; null without sessions. */
export const crashFreeRate = (c: { sessions: number; crashed: number }) =>
  c.sessions > 0 ? (c.sessions - c.crashed) / c.sessions : null
