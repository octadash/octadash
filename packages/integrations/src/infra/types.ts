import type { IntegrationContext, LocalizedText, TestResult } from '../types'

/** What a container is doing, the same words for every platform. */
export type InfraState = 'running' | 'starting' | 'restarting' | 'degraded' | 'stopped' | 'unknown'

/** Its health check, when it has one. */
export type InfraHealth = 'healthy' | 'unhealthy' | 'unknown'

/**
 * One thing a platform runs: an app, a service made of several containers,
 * or a database. Only what Octadash reads is kept: never environment
 * variables, passwords or connection strings, even when the token can see them.
 */
export interface InfraResource {
  /** The platform's id; never changes. */
  id: string
  kind: 'app' | 'service' | 'database'
  name: string
  /** The platform's project and environment: "Shop › production". */
  group: string
  /** The platform's own words ("running:healthy"), kept as it said them. */
  status: string
  state: InfraState
  health: InfraHealth
  /** Restarts the platform counted since the last deploy; 0 when it does not count. */
  restarts: number
  lastRestartAt: Date | null
  /** Why it last restarted, in the platform's words ("crash"); null when it does not say. */
  lastRestartReason: string | null
  /** The platform stopped restarting it: it crashed too many times. */
  gaveUp: boolean
  /** The first public address, when it has one. */
  url: string | null
  /** Its page on the platform. */
  link: string | null
}

export type InfraDeployStatus = 'queued' | 'running' | 'finished' | 'failed' | 'cancelled'

/** One deploy of an app. */
export interface InfraDeploy {
  id: string
  resourceId: string
  status: InfraDeployStatus
  /** The commit it built, '' when none (an image, a restart). */
  commit: string
  /** The commit's first line. */
  message: string
  /** Only a restart, nothing built. */
  restartOnly: boolean
  rollback: boolean
  startedAt: Date
  finishedAt: Date | null
  link: string | null
}

export interface InfraConfig {
  /** The platform's address, "https://coolify.example.com". */
  url: string
  key: string
}

/**
 * A platform Octadash watches the containers of. Read-only by contract: no
 * method deploys, restarts or changes anything there.
 */
export interface InfraPlatform {
  /** Stored in the database; never renamed. */
  id: 'coolify'
  name: string
  urlPlaceholder: string
  keyHelp: LocalizedText
  check(config: InfraConfig, ctx: IntegrationContext): Promise<TestResult>
  resources(config: InfraConfig, ctx: IntegrationContext): Promise<InfraResource[]>
  /** Deploys running or waiting now, every app at once. */
  running(config: InfraConfig, ctx: IntegrationContext): Promise<InfraDeploy[]>
  /** The last deploys of one app, newest first. */
  deploys(
    config: InfraConfig,
    ctx: IntegrationContext,
    resourceId: string,
    take: number,
  ): Promise<InfraDeploy[]>
}
