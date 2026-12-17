import { type BackupRun, getOrganizationSettings } from '@octadash/db'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { BackupScheduleDialog } from '@/components/backup-schedule-dialog'
import { BackupTargetDialog } from '@/components/backup-target-dialog'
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
import { loadBackups } from '@/server/backups'
import { services } from '@/server/context'

/** Without a good backup for this long, the card warns. */
const STALE_MS = 2 * 86_400_000

const num = (value: unknown) => (typeof value === 'number' ? value : null)

/**
 * Settings › File storage's "Backups": the daily backup the worker makes when
 * an owner turns it on (when, the next one, and whether the last one worked),
 * the backup and check runs this install recorded (the worker's and those of
 * `octadash backup` and `octadash verify` on the server), the last good
 * backup with its sizes and the last check of one, and a warning when the
 * last good backup is old.
 */
export async function BackupRunsCard({ orgId }: { orgId: string }) {
  const { db } = services()
  const [{ schedule, target, runs, health }, settings, t, format, locale] = await Promise.all([
    loadBackups(10),
    getOrganizationSettings(db, orgId),
    getTranslations('storage.backups'),
    getFormatter(),
    getLocale(),
  ])
  const now = Date.now()
  const docs = `https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/self-hosting/backups`
  const lastGood = runs.find((r) => r.kind === 'backup' && r.ok === true)
  const wentTo = runs.find((r) => r.kind === 'backup' && typeof r.detail.target === 'string')
    ?.detail.target as string | undefined
  const hostOf = (address: string) => {
    try {
      return new URL(address).host
    } catch {
      return address
    }
  }
  const targetLine = target
    ? t('target.panel', {
        host: hostOf(target.endpoint),
        bucket: target.bucket,
        folder: target.prefix,
      })
    : wentTo
      ? t('target.serverWent', { where: wentTo.replace(/^https?:\/\//, '') })
      : t('target.server')
  const lastCheck = runs.find((r) => r.kind === 'verify' && runResult(r, now) !== 'running')
  const stale = !lastGood || now - (lastGood.finishedAt ?? lastGood.startedAt).getTime() > STALE_MS
  const bytes = (n: number | null) => (n === null ? '–' : readableBytes(n, locale))
  const sizes = (run: BackupRun) => {
    const files = run.detail.files as { count?: number } | undefined
    return t(typeof run.detail.clickhouseBase === 'string' ? 'sizesChanged' : 'sizes', {
      postgres: bytes(num(run.detail.postgresBytes)),
      clickhouse: bytes(num(run.detail.clickhouseBytes)),
      files: num(files?.count) ?? 0,
    })
  }
  const moment = (date: Date) =>
    format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short', timeZone: settings.timeZone })
  const scheduleLine =
    health.state === 'off' || !schedule
      ? t('schedule.off')
      : health.state === 'failed'
        ? t('schedule.failed', { when: moment(health.slot), error: health.error ?? t('stopped') })
        : health.state === 'late'
          ? t('schedule.late', { when: moment(health.slot) })
          : t(schedule.verify ? 'schedule.onVerify' : 'schedule.on', {
              time: schedule.time,
              zone: schedule.timeZone,
              next: moment(health.next),
            })
  const scheduleDot =
    health.state === 'off'
      ? 'unknown'
      : health.state === 'failed' || health.state === 'late'
        ? 'down'
        : 'up'
  const checked = (run: BackupRun) =>
    t('checked', {
      postgres: num(run.detail.postgresTables) ?? 0,
      clickhouse: num(run.detail.clickhouseTables) ?? 0,
    })

  return (
    <SettingsCard title={t('title')}>
      <div className="flex flex-col gap-3 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="flex items-center gap-3 text-sm">
          <StatusDot status={target ? 'up' : 'unknown'} />
          <span>{targetLine}</span>
        </p>
        <BackupTargetDialog
          target={
            target
              ? {
                  endpoint: target.endpoint,
                  bucket: target.bucket,
                  region: target.region,
                  prefix: target.prefix,
                  accessKeyId: target.accessKeyId,
                }
              : null
          }
        />
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="flex items-center gap-3 text-sm">
          <StatusDot status={scheduleDot} />
          <span>{scheduleLine}</span>
        </p>
        <BackupScheduleDialog
          schedule={schedule ? { time: schedule.time, verify: schedule.verify } : null}
          timeZone={settings.timeZone}
        />
      </div>
      {runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {schedule
            ? t('noneScheduled')
            : t.rich('none', { code: (chunks) => <code>{chunks}</code> })}{' '}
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
                      <TableCell className="text-sm">
                        {t(`kinds.${run.kind}`)}
                        {run.detail.trigger === 'schedule' && (
                          <span className="text-muted-foreground"> · {t('scheduled')}</span>
                        )}
                      </TableCell>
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
