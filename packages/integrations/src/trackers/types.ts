import type { IntegrationContext, LocalizedText } from '../types'

/**
 * Where an issue is opened: a GitHub repository, a Linear team, a Jira
 * project. Not secret; kept in the connection's config.
 */
export interface TrackerPlace {
  /** GitHub: "owner/repo". Linear: the team key ("ENG"). Jira: the project key ("SHOP"). */
  place: string
  /** Jira only: the site, "https://acme.atlassian.net". */
  site?: string
  /** Jira only: the account e-mail the API token belongs to. */
  email?: string
  /** Jira only: the issue type, "Bug" or "Task". */
  issueType?: string
}

/** An issue as opened on the tracker. */
export interface TrackerIssue {
  /** The tracker's own id. */
  id: string
  /** What people call it: "#42", "ENG-123", "SHOP-7". */
  key: string
  url: string
}

export class TrackerError extends Error {}

/**
 * A tracker Octadash opens issues in, from an error or an emergency. It only
 * creates issues: never reads, edits or closes them.
 */
export interface Tracker {
  /** Stored in the database; never renamed. */
  id: 'github_issues' | 'linear' | 'jira'
  name: string
  /** How to make the token, with the least access that works. */
  tokenHelp: LocalizedText
  /** What `place` is called: "Repository", "Team key". */
  placeWord: LocalizedText
  placeExample: string
  /** Checks the token reaches the place; returns its display name. Throws TrackerError. */
  check(place: TrackerPlace, token: string, ctx: IntegrationContext): Promise<string>
  /** Opens one issue. Throws TrackerError with the tracker's words. */
  open(
    place: TrackerPlace,
    token: string,
    issue: { title: string; body: string },
    ctx: IntegrationContext,
  ): Promise<TrackerIssue>
}
