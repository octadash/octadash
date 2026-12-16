import { type BackupRun, listBackupRuns } from '@octadash/db'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { SettingsCard } from '@/components/settings-page'
import { StatusDot } from '@/components/status-dot'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { runResult } from '@/lib/backups'
import { readableBytes } from '@/lib/logs'
import { services } from '@/server/context'

/** Without a good backup for this long, the card warns. */
const STALE_MS = 2 * 86_400_000

const num = (value: unknown) => (typeof value === 'number' ? value : null)

/**
 * Settings › File storage's "Backups": the `octadash backup` and `octadash
 * verify` runs this install recorded, the last good backup with its sizes and
 * the last check of one, and a warning when the last good backup is old.
 * The commands run on the server; the card only reads what they wrote.
 */
export async function BackupRunsCard() {
  const { db } = services()
  const [runs, t, format, locale] = await Promise.all([
    listBackupRuns(db, 10).catch((): BackupRun[] => []),
    getTranslations('storage.backups'),
    getFormatter(),
    getLocale(),
  ])
  const now = Date.now()
  const docs = `https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/self-hosting/backups`
  const lastGood = runs.find((r) => r.kind === 'backup' && r.ok === true)
  const lastCheck = runs.find((r) => r.kind === 'verify' && runResult(r, now) !== 'running')
  const stale = !lastGood || now - (lastGood.finishedAt ?? lastGood.startedAt).getTime() > STALE_MS
  const bytes = (n: number | null) => (n === null ? '–' : readableBytes(n, locale))
  const sizes = (run: BackupRun) => {
    const files = run.detail.files as { count?: number } | undefined
    return t('sizes', {
      postgres: bytes(num(run.detail.postgresBytes)),
      clickhouse: bytes(num(run.detail.clickhouseBytes)),
      files: num(files?.count) ?? 0,
    })
  }
  const checked = (run: BackupRun) =>
    t('checked', {
      postgres: num(run.detail.postgresTables) ?? 0,
      clickhouse: num(run.detail.clickhouseTables) ?? 0,
    })

  return (
    <SettingsCard title={t('title')}>
      {runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t.rich('none', { code: (chunks) => <code>{chunks}</code> })}{' '}
          <a href={docs} className="text-brand underline-offset-4 hover:underline">
            {t('how')}
          </a>
        </p>
      ) : (
        <>
          <p className="flex items-center gap-3 text-sm">
            <StatusDot status={stale ? 'down' : 'up'} />
            <span>
              {lastGood
                ? t(stale ? 'lastOld' : 'last', {
                    when: format.relativeTime(lastGood.finishedAt ?? lastGood.startedAt, now),
                  })
                : t('noneGood')}
              {lastGood && <span className="text-muted-foreground"> · {sizes(lastGood)}</span>}
            </span>
          </p>
          <p className="flex items-center gap-3 text-sm">
            <StatusDot status={!lastCheck ? 'unknown' : lastCheck.ok === true ? 'up' : 'down'} />
            <span>
              {!lastCheck
                ? t.rich('noCheck', { code: (chunks) => <code>{chunks}</code> })
                : lastCheck.ok === true
                  ? t('checkOk', {
                      when: format.relativeTime(lastCheck.finishedAt ?? lastCheck.startedAt, now),
                      id: lastCheck.backupId ?? '',
                    })
                  : t('checkFailed', {
                      when: format.relativeTime(lastCheck.startedAt, now),
                      error: lastCheck.error ?? t('stopped'),
                    })}
            </span>
          </p>
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.when')}</TableHead>
                  <TableHead>{t('columns.kind')}</TableHead>
                  <TableHead>{t('columns.result')}</TableHead>
                  <TableHead>{t('columns.detail')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((run) => {
                  const result = runResult(run, now)
                  return (
                    <TableRow key={run.id}>
                      <TableCell className="text-sm whitespace-nowrap">
                        {format.dateTime(run.startedAt, {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </TableCell>
                      <TableCell className="text-sm">{t(`kinds.${run.kind}`)}</TableCell>
                      <TableCell className="text-sm">
                        <span className="inline-flex items-center gap-1.5">
                          <StatusDot
                            status={
                              result === 'ok' ? 'up' : result === 'running' ? 'unknown' : 'down'
                            }
                          />
                          {t(`results.${result}`)}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-md text-sm text-muted-foreground">
                        {result === 'failed'
                          ? run.error
                          : result === 'ok'
                            ? run.kind === 'backup'
                              ? sizes(run)
                              : checked(run)
                            : (run.backupId ?? '')}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </SettingsCard>
  )
}
