import { githubIssues } from './github'
import { jira } from './jira'
import { linear } from './linear'
import type { Tracker } from './types'

export { adf, jiraSite } from './jira'
export * from './types'
export { githubIssues, jira, linear }

/** Where an error or an emergency can become an issue. */
export const TRACKERS: Tracker[] = [githubIssues, linear, jira]

export function tracker(id: string): Tracker | undefined {
  return TRACKERS.find((t) => t.id === id)
}
