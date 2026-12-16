import { TRACKERS } from '@octadash/integrations'
import { ListTodoIcon } from 'lucide-react'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { RemoveTrackerDialog, TrackerConnectDialog } from '@/components/tracker-forms'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { listTrackers } from '@/server/trackers'

/**
 * Settings › Integrations, "Issue trackers": where "Open issue" on an error
 * or an emergency sends it. One row per tracker and place.
 */
export async function TrackerConnections({ orgId, manager }: { orgId: string; manager: boolean }) {
  const [t, tc, format, locale, trackers] = await Promise.all([
    getTranslations('trackers'),
    getTranslations('common'),
    getFormatter(),
    getLocale(),
    listTrackers(orgId),
  ])
  const lang = locale === 'pt-BR' ? 'pt-BR' : 'en'
  const now = new Date()
  return (
    <section className="flex flex-col gap-3" aria-labelledby="trackers-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 id="trackers-title" className="font-display text-lg font-semibold">
            {t('sectionTitle')}
          </h2>
          <p className="inline-flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
            {t('sectionIntro')}
            <InfoTip label={t('infoLabel')} title={t('sectionTitle')}>
              {t('info')}
            </InfoTip>
          </p>
        </div>
        {manager && (
          <TrackerConnectDialog
            kinds={TRACKERS.map((k) => ({
              id: k.id,
              name: k.name,
              place: k.placeWord[lang],
              placeExample: k.placeExample,
              tokenHelp: k.tokenHelp[lang],
            }))}
            labels={{
              button: t('connect.button'),
              title: t('connect.title'),
              body: t('connect.body'),
              tracker: t('connect.tracker'),
              token: t('connect.token'),
              tokenInfoLabel: t('connect.tokenInfoLabel'),
              site: t('connect.site'),
              siteHint: t('connect.siteHint'),
              email: t('connect.email'),
              emailHint: t('connect.emailHint'),
              issueType: t('connect.issueType'),
              issueTypeHint: t('connect.issueTypeHint'),
              name: t('connect.name'),
              nameHint: t('connect.nameHint'),
              submit: t('connect.submit'),
              cancel: tc('cancel'),
            }}
            variant={trackers.length > 0 ? 'outline' : 'default'}
          />
        )}
      </div>
      {trackers.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
          <ListTodoIcon aria-hidden className="size-4 shrink-0" />
          {t('sectionEmpty')}
        </p>
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.tracker')}</TableHead>
                <TableHead>{t('columns.place')}</TableHead>
                <TableHead>{t('columns.state')}</TableHead>
                {manager && (
                  <TableHead>
                    <span className="sr-only">{t('remove')}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {trackers.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <span className="font-medium">{r.name}</span>
                    <Badge variant="secondary" className="ml-2">
                      {r.tracker.name}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{r.place}</TableCell>
                  <TableCell className="text-sm whitespace-normal">
                    {r.row.status === 'failing' ? (
                      <span>
                        <span className="font-medium text-error">{t('failing')}</span>
                        {r.row.last_error && (
                          <span className="block max-w-72 wrap-anywhere text-xs text-muted-foreground">
                            {r.row.last_error}
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        {r.row.synced_at
                          ? t('used', { time: format.relativeTime(r.row.synced_at, now) })
                          : t('ready')}
                      </span>
                    )}
                  </TableCell>
                  {manager && (
                    <TableCell className="text-right">
                      <RemoveTrackerDialog
                        connection={r.id}
                        labels={{
                          trigger: t('removeLabel', { name: r.name }),
                          title: t('removeTitle', { name: r.name }),
                          body: t('removeBody'),
                          cancel: tc('cancel'),
                          confirm: t('removeConfirm'),
                        }}
                      />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
