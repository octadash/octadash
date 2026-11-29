import type { IntegrationContext } from '../types'
import type {
  InfraConfig,
  InfraDeploy,
  InfraDeployStatus,
  InfraHealth,
  InfraPlatform,
  InfraResource,
  InfraState,
} from './types'

/** The platform's address without a trailing slash or /api. */
export function coolifyBase(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api(\/v1)?$/, '')
}

class CoolifyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function getText(config: InfraConfig, ctx: IntegrationContext, path: string) {
  const response = await ctx.fetch(`${coolifyBase(config.url)}/api/v1${path}`, {
    headers: {
      authorization: `Bearer ${config.key}`,
      accept: 'application/json',
      'user-agent': 'Octadash',
    },
    signal: ctx.signal,
  })
  const text = await response.text()
  if (!response.ok) {
    let message = text.slice(0, 300)
    try {
      message = (JSON.parse(text) as { message?: string }).message ?? message
    } catch {
      // Not JSON: keep the text.
    }
    throw new CoolifyError(message || `HTTP ${response.status}`, response.status)
  }
  return text
}

const get = async <T>(config: InfraConfig, ctx: IntegrationContext, path: string) =>
  JSON.parse(await getText(config, ctx, path)) as T

/** "running:healthy", "exited:unhealthy", "degraded:unhealthy", "exited". */
export function coolifyStatus(status: string): { state: InfraState; health: InfraHealth } {
  const [word = '', check = ''] = status.toLowerCase().split(/[:()\s]+/)
  const state: InfraState =
    word === 'running'
      ? 'running'
      : word === 'starting' || word === 'created'
        ? 'starting'
        : word === 'restarting'
          ? 'restarting'
          : word === 'degraded'
            ? 'degraded'
            : ['exited', 'stopped', 'dead', 'removing', 'paused'].includes(word)
              ? 'stopped'
              : 'unknown'
  const health: InfraHealth =
    check === 'healthy' ? 'healthy' : check === 'unhealthy' ? 'unhealthy' : 'unknown'
  return { state, health }
}

const DEPLOY_STATUS: Record<string, InfraDeployStatus> = {
  queued: 'queued',
  in_progress: 'running',
  finished: 'finished',
  failed: 'failed',
  'cancelled-by-user': 'cancelled',
  cancelled: 'cancelled',
}

const date = (value: unknown): Date | null => {
  if (typeof value !== 'string' || !value) return null
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? null : at
}

/** What a resource of GET /resources holds that Octadash reads. Everything else is ignored. */
export interface CoolifyResourceRow {
  uuid: string
  name: string
  type: string
  status?: string | null
  environment_id?: number | null
  fqdn?: string | null
  restart_count?: number | null
  last_restart_at?: string | null
  last_restart_type?: string | null
  restart_limit_reached?: boolean | null
}

export interface CoolifyDeployRow {
  deployment_uuid: string
  status: string
  commit?: string | null
  commit_message?: string | null
  created_at?: string | null
  updated_at?: string | null
  finished_at?: string | null
  restart_only?: boolean | null
  rollback?: boolean | null
  deployment_url?: string | null
}

/** Where an environment sits: names for the group, ids for the link. */
export interface CoolifyPlace {
  project: string
  projectUuid: string
  environment: string
  environmentUuid: string
}

export function coolifyResource(
  row: CoolifyResourceRow,
  base: string,
  places: Map<number, CoolifyPlace>,
): InfraResource {
  const kind = row.type === 'application' ? 'app' : row.type === 'service' ? 'service' : 'database'
  const status = String(row.status ?? '')
  const place = row.environment_id != null ? places.get(row.environment_id) : undefined
  const url =
    String(row.fqdn ?? '')
      .split(',')
      .map((u) => u.trim())
      .find((u) => /^https?:\/\//.test(u)) ?? null
  return {
    id: row.uuid,
    kind,
    name: row.name,
    group: place
      ? place.environment === 'production'
        ? place.project
        : `${place.project} › ${place.environment}`
      : '',
    status,
    ...coolifyStatus(status),
    restarts: Number(row.restart_count ?? 0) || 0,
    lastRestartAt: date(row.last_restart_at),
    lastRestartReason: row.last_restart_type ?? null,
    gaveUp: row.restart_limit_reached === true,
    url,
    link: place
      ? `${base}/project/${place.projectUuid}/environment/${place.environmentUuid}/${
          kind === 'app' ? 'application' : kind
        }/${row.uuid}`
      : null,
  }
}

export function coolifyDeploy(
  row: CoolifyDeployRow,
  base: string,
  /** The app, when its own list was read. */
  app?: string,
): InfraDeploy | null {
  // The app's uuid sits in the link: /project/<p>/environment/<e>/application/<app>/deployment/<d>.
  const resourceId =
    /\/application\/([^/]+)\/deployment\//.exec(row.deployment_url ?? '')?.[1] ?? app
  const startedAt = date(row.created_at)
  if (!resourceId || !startedAt) return null
  const status = DEPLOY_STATUS[row.status] ?? 'running'
  const done = status === 'finished' || status === 'failed' || status === 'cancelled'
  return {
    id: row.deployment_uuid,
    resourceId,
    status,
    commit: row.commit && row.commit !== 'HEAD' ? row.commit : '',
    message:
      String(row.commit_message ?? '')
        .split('\n')[0]
        ?.trim() ?? '',
    restartOnly: row.restart_only === true,
    rollback: row.rollback === true,
    startedAt,
    finishedAt: done ? (date(row.finished_at) ?? date(row.updated_at)) : null,
    link: row.deployment_url ? `${base}${row.deployment_url}` : null,
  }
}

/** Environments by id, read once an hour per address, or sooner when a new one shows up. */
const placesCache = new Map<string, { at: number; places: Map<number, CoolifyPlace> }>()
const PLACES_MS = 3_600_000
const PLACES_RETRY_MS = 5 * 60_000

async function placesOf(
  config: InfraConfig,
  ctx: IntegrationContext,
  needed: number[],
): Promise<Map<number, CoolifyPlace>> {
  const base = coolifyBase(config.url)
  const cached = placesCache.get(base)
  const age = cached ? Date.now() - cached.at : Number.POSITIVE_INFINITY
  const missing = cached ? needed.some((id) => !cached.places.has(id)) : true
  if (cached && age < PLACES_MS && (!missing || age < PLACES_RETRY_MS)) return cached.places
  const projects = await get<{ uuid: string; name: string }[]>(config, ctx, '/projects')
  const places = new Map<number, CoolifyPlace>()
  for (const project of projects) {
    const full = await get<{ environments?: { id: number; uuid: string; name: string }[] }>(
      config,
      ctx,
      `/projects/${encodeURIComponent(project.uuid)}`,
    )
    for (const env of full.environments ?? [])
      places.set(env.id, {
        project: project.name,
        projectUuid: project.uuid,
        environment: env.name,
        environmentUuid: env.uuid,
      })
  }
  placesCache.set(base, { at: Date.now(), places })
  return places
}

/**
 * Coolify (v4), read with an API token: every app, service and database with
 * its state, health check and restarts, and each app's deploys. A token with
 * the "read" permission is enough; Octadash keeps none of the passwords or
 * variables a "read:sensitive" token would also show.
 */
export const coolify: InfraPlatform = {
  id: 'coolify',
  name: 'Coolify',
  urlPlaceholder: 'https://coolify.example.com',
  keyHelp: {
    en: 'In Coolify, Keys & Tokens › API tokens › Create, with the "read" permission only. Octadash reads the state of each app, service and database and the deploys of each app; it never deploys, restarts or changes anything there. The token is stored encrypted and never comes back to the browser.',
    'pt-BR':
      'No Coolify, Keys & Tokens › API tokens › Create, só com a permissão "read". O Octadash lê o estado de cada app, serviço e banco e os deploys de cada app; nunca faz deploy, reinicia ou muda nada lá. O token fica criptografado e nunca volta para o navegador.',
  },
  async check(config, ctx) {
    try {
      // /version answers plain text ("4.7.10"); /resources proves the token reads.
      const version = (await getText(config, ctx, '/version')).replace(/"/g, '').trim()
      await get<unknown[]>(config, ctx, '/resources')
      return { ok: true, message: version ? `Coolify ${version.slice(0, 40)}` : undefined }
    } catch (error) {
      // A refused token needs no detail: the panel says it in the person's language.
      if (error instanceof CoolifyError && (error.status === 401 || error.status === 403))
        return { ok: false }
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  },
  async resources(config, ctx) {
    const rows = await get<CoolifyResourceRow[]>(config, ctx, '/resources')
    const places = await placesOf(
      config,
      ctx,
      rows.map((r) => r.environment_id).filter((id): id is number => typeof id === 'number'),
    )
    const base = coolifyBase(config.url)
    return rows.filter((r) => r.uuid && r.name).map((r) => coolifyResource(r, base, places))
  },
  async running(config, ctx) {
    const rows = await get<CoolifyDeployRow[]>(config, ctx, '/deployments')
    const base = coolifyBase(config.url)
    return rows.map((r) => coolifyDeploy(r, base)).filter((d): d is InfraDeploy => d !== null)
  },
  async deploys(config, ctx, resourceId, take) {
    const body = await get<{ deployments?: CoolifyDeployRow[] } | CoolifyDeployRow[]>(
      config,
      ctx,
      `/deployments/applications/${encodeURIComponent(resourceId)}?take=${take}`,
    )
    const rows = Array.isArray(body) ? body : (body.deployments ?? [])
    const base = coolifyBase(config.url)
    return rows
      .map((r) => coolifyDeploy(r, base, resourceId))
      .filter((d): d is InfraDeploy => d !== null)
  },
}
