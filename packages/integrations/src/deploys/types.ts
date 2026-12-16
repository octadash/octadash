import type { LocalizedText, SetupGuide } from '../types'

export type DeployHookStatus = 'queued' | 'running' | 'finished' | 'failed' | 'cancelled'

/** What was deployed: a repository, a Vercel project. Each gets its product in Octadash. */
export interface DeployHookTarget {
  /** The platform's id or full name; never changes. */
  id: string
  name: string
  /** Its page on the platform. */
  link: string | null
}

/** One deploy as a webhook told it, in the same words for every platform. */
export interface DeployHookDeploy {
  /** The platform's id: a later webhook with the same id moves the same deploy. */
  key: string
  environment: string
  status: DeployHookStatus
  /** A release tag, when it is one. */
  version: string
  commit: string
  /** The commit's first line, or the release name. */
  message: string
  ref: string
  /** The platform login of who made it; never an e-mail. */
  author: string
  /** The deploy's page on the platform. */
  url: string | null
  startedAt: Date
  finishedAt: Date | null
}

export type DeployHookResult =
  /** A deploy started, moved or ended. */
  | { kind: 'deploy'; target: DeployHookTarget; deploy: DeployHookDeploy; event: string }
  /** No deploy, but it names what is deployed (GitHub's ping): it is listed to get its product. */
  | { kind: 'target'; target: DeployHookTarget | null; event: string }
  /** An event that says nothing about deploys (a push, a preview deploy promoted elsewhere). */
  | { kind: 'other'; event: string }

export interface DeployHookInput {
  body: string
  headers: Headers
  received: Date
}

/**
 * A platform that tells Octadash about deploys with a signed webhook. Read
 * only: nothing here calls the platform.
 */
export interface DeployPlatform {
  /** Stored in the database; never renamed. */
  id: 'github' | 'vercel'
  name: string
  /**
   * Who makes the signing secret: Octadash (GitHub asks for one, so the panel
   * shows the one it made) or the platform (Vercel shows its own once, and
   * the person pastes it in the panel).
   */
  secretBy: 'octadash' | 'platform'
  /** Where the webhook is added and how. */
  guide: SetupGuide
  /** What a target is called on this platform: "repository", "project". */
  targetWord: LocalizedText
  /** True when the body was signed with this secret. */
  verify(input: DeployHookInput, secret: string): boolean
  /** Reads a verified webhook. Throws on a body that is not the platform's JSON. */
  parse(input: DeployHookInput): DeployHookResult
}
