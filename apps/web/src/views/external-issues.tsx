import { ExternalLinkIcon } from 'lucide-react'
import { getFormatter, getTranslations } from 'next-intl/server'
import { OpenIssueDialog } from '@/components/tracker-forms'
import { externalIssuesOf, trackerChoices } from '@/server/trackers'

/** "Open issue" on an error issue or an emergency, with the words Octadash wrote. */
export async function OpenIssueButton({
  orgId,
  projectId,
  subject,
  subjectId,
  path,
  draft,
  manager,
}: {
  orgId: string
  projectId: string
  subject: 'issue' | 'emergency'
  subjectId: string
  path: string
  draft: { title: string; body: string }
  manager: boolean
}) {
  const [t, tc, trackers] = await Promise.all([
    getTranslations('trackers.open'),
    getTranslations('common'),
    trackerChoices(orgId, projectId),
  ])
  return (
    <OpenIssueDialog
      subject={subject}
      subjectId={subjectId}
      path={path}
      trackers={trackers}
      draft={draft}
      connectHref={manager ? '/settings/integrations#trackers-title' : null}
      labels={{
        button: t('button'),
        title: t('title'),
        body: t('body'),
        tracker: t('tracker'),
        issueTitle: t('issueTitle'),
        issueBody: t('issueBody'),
        issueBodyHint: t('issueBodyHint'),
        none: t('none'),
        noneMember: t('noneMember'),
        connect: t('connect'),
        submit: t('submit'),
        cancel: tc('cancel'),
      }}
    />
  )
}

/** The issues opened from here, with who opened them and when; nothing when none. */
export async function ExternalIssueLinks({
  orgId,
  subject,
  subjectId,
}: {
  orgId: string
  subject: 'issue' | 'emergency'
  subjectId: string
}) {
  const [t, format, issues] = await Promise.all([
    getTranslations('trackers.open'),
    getFormatter(),
    externalIssuesOf(orgId, subject, subjectId),
  ])
  if (issues.length === 0) return null
  const now = new Date()
  return (
    <section aria-labelledby={`opened-${subjectId}`} className="flex flex-col gap-2 text-sm">
      <h2 id={`opened-${subjectId}`} className="font-medium">
        {t('opened')}
      </h2>
      <ul className="flex flex-col gap-1">
        {issues.map((i) => (
          <li key={i.url} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <a
              href={i.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-brand underline-offset-4 hover:underline"
            >
              {i.tracker} {i.key}
              <ExternalLinkIcon aria-hidden className="size-3.5" />
            </a>
            <span className="min-w-0 truncate">{i.title}</span>
            <span className="text-muted-foreground">
              {t('openedBy', { name: i.createdBy, time: format.relativeTime(i.createdAt, now) })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
