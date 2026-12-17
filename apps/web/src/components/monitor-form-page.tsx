import { generateHeartbeatToken, listRules, listSources, monitorUsers } from '@octadash/db'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { durationLabel, GRACES, INTERVALS } from '@/lib/monitors'
import { services } from '@/server/context'
import { listProjects } from '@/server/visible'
import { HourBar } from '@/views/overview-parts'
import { MonitorForm, type MonitorFormLabels, type MonitorFormValues } from './monitor-form'
import { Card, CardContent } from './ui/card'

const TIMEOUTS = [5, 10, 20, 30] as const
/** "Slow above" choices, in milliseconds; 0 is no line. */
const SLOWS = [0, 300, 500, 1000, 2000, 3000, 5000, 10_000] as const

/**
 * The add and edit monitor page: the form on the left, and on the right an
 * example of what monitors look like and how checks work (or why heartbeats).
 */
export async function MonitorFormPage({
  orgId,
  project,
  values,
  timeZone,
  children,
}: {
  orgId: string
  project: { id: string; name: string; slug: string }
  values: Partial<MonitorFormValues>
  timeZone: string
  /** Under the heartbeat address: whether calls arrive. */
  children?: React.ReactNode
}) {
  const { db, env } = services()
  const [t, tu, common, rules, sources, products, users] = await Promise.all([
    getTranslations('monitorForm'),
    getTranslations('uptime'),
    getTranslations('common'),
    listRules(db, orgId, project.id),
    listSources(db, orgId, project.id),
    listProjects(db, orgId),
    values.id ? monitorUsers(db, orgId, [values.id]) : new Map<string, string[]>(),
  ])
  const editing = Boolean(values.id)
  const token = values.token ?? generateHeartbeatToken()
  const full: MonitorFormValues = {
    id: values.id,
    name: values.name ?? t('kinds.site.label'),
    kind: values.kind ?? 'site',
    url: values.url ?? '',
    host: values.host ?? '',
    port: values.port ?? '',
    recordType: values.recordType ?? 'A',
    payload: values.payload ?? '',
    keyword: values.keyword ?? '',
    keywordAbsent: values.keywordAbsent ?? false,
    interval: values.interval ?? 60,
    timeout: values.timeout ?? 10,
    grace: values.grace ?? 1800,
    schedule: values.schedule ?? null,
    token,
    sourceId: values.sourceId ?? null,
    runbook: values.runbook ?? '',
    slowMs: values.slowMs ?? null,
    statusParts: values.statusParts ?? [],
    usedBy: values.id ? (users.get(values.id) ?? []) : [],
  }
  const duration = (seconds: number) => durationLabel(seconds, (key, v) => tu(key, v))
  const wait = (rules.find((r) => r.kind === 'monitor_down')?.params.minutes as number) ?? 2
  const kindLabel = (k: 'site' | 'health' | 'heartbeat' | 'port' | 'status' | 'dns' | 'ping') => ({
    label: t(`kinds.${k}.label`),
    hint: t(`kinds.${k}.hint`),
  })
  const labels: MonitorFormLabels = {
    what: t('what'),
    kinds: {
      site: kindLabel('site'),
      health: kindLabel('health'),
      heartbeat: kindLabel('heartbeat'),
      port: kindLabel('port'),
      status: kindLabel('status'),
      dns: kindLabel('dns'),
      ping: kindLabel('ping'),
    },
    name: t('name'),
    nameHint: t('nameHint', { product: project.name, name: '{name}' }),
    url: t('url'),
    urlHint: {
      site: t('urlHint.site'),
      health: t('urlHint.health'),
      status: t('urlHint.status'),
    },
    provider: t('provider'),
    providerHint: t('providerHint'),
    providerOther: t('providerOther'),
    parts: {
      legend: t('parts.legend'),
      whole: t('parts.whole'),
      wholeHint: t('parts.wholeHint'),
      some: t('parts.some'),
      someHint: t('parts.someHint'),
      search: t('parts.search'),
      loading: t('parts.loading'),
      chosenNone: t('parts.chosenNone'),
      chosenOne: t('parts.chosenOne'),
      chosenMany: t('parts.chosenMany', { count: '{count}' }),
      noMatch: t('parts.noMatch'),
      gone: t('parts.gone'),
      states: {
        degraded_performance: t('parts.states.degraded_performance'),
        partial_outage: t('parts.states.partial_outage'),
        major_outage: t('parts.states.major_outage'),
        under_maintenance: t('parts.states.under_maintenance'),
      },
    },
    protocol: t('protocol'),
    host: t('host'),
    hostHint: t('hostHint'),
    portNumber: t('portNumber'),
    recordType: t('recordType'),
    dnsName: t('dnsName'),
    dnsNameHint: t('dnsNameHint'),
    dnsExpected: t('dnsExpected'),
    dnsExpectedHint: t('dnsExpectedHint'),
    dnsInfo: { label: t('dnsInfoLabel'), body: t('dnsInfo') },
    pingHostHint: t('pingHostHint'),
    pingInfo: { label: t('pingInfoLabel'), body: t('pingInfo') },
    payload: t('payload'),
    payloadHint: { tcp: t('payloadHintTcp'), udp: t('payloadHintUdp') },
    payloadInfo: { label: t('payloadInfoLabel'), body: t('payloadInfo') },
    sip: t('sip'),
    keyword: t('keyword'),
    keywordHintPort: t('keywordHintPort'),
    pageText: t('pageText'),
    keywordModes: { contains: t('keywordModes.contains'), absent: t('keywordModes.absent') },
    keywordText: t('keywordText'),
    keywordPageHint: t('keywordPageHint'),
    homeTitle: t('homeTitle'),
    homeMore: t('homeMore'),
    homeBody: t('homeBody'),
    source: t('source'),
    sourceHint: t('sourceHint'),
    sourceNone: t('sourceNone'),
    sourceInfo: { label: t('sourceInfoLabel'), body: t('sourceInfo') },
    usedBy: t('usedBy', { product: project.name }),
    usedByInfo: { label: t('usedByInfoLabel'), body: t('usedByInfo') },
    snippetsTitle: t('snippetsTitle'),
    framework: t('framework'),
    runner: t('runner'),
    other: t('other'),
    every: t('every'),
    timeout: t('timeout'),
    checkNow: t('checkNow'),
    expected: t('expected'),
    expectedHint: t('expectedHint'),
    expectModes: {
      interval: t('expectModes.interval'),
      daily: t('expectModes.daily'),
      cron: t('expectModes.cron'),
    },
    at: t('at'),
    cron: t('cron'),
    cronHint: t('cronHint', { zone: timeZone }),
    grace: t('grace'),
    graceHint: t('graceHint'),
    graceInfo: { label: t('graceInfoLabel'), title: t('grace'), body: t('graceInfo') },
    callTitle: t('callTitle'),
    failHint: t('failHint'),
    runbook: t('runbook'),
    runbookHint: t('runbookHint'),
    runbookInfo: { label: t('runbookInfoLabel'), body: t('runbookInfo') },
    slow: t('slow'),
    slowInfo: { label: t('slowInfoLabel'), body: t('slowInfo') },
    submit: editing ? t('submitSave') : t('submitAdd'),
    cancel: common('cancel'),
    copy: common('copy'),
    copied: common('copied'),
  }
  const day = (missed: boolean) =>
    Array.from({ length: 30 }, (_, i) => (missed && i === 27 ? 'down' : 'up') as 'up' | 'down')

  const preview = (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t('preview.title')}</h2>
          <span className="text-xs text-muted-foreground">{t('preview.example')}</span>
        </div>
        <ul className="flex flex-col gap-2.5 text-sm">
          {(
            [
              ['site', 'siteLine', false],
              ['api', 'apiLine', false],
              ['backup', 'backupLine', true],
            ] as const
          ).map(([name, line, missed]) => (
            <li key={name} className="flex flex-col gap-1">
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-medium">
                  <span aria-hidden className={missed ? 'text-error' : 'text-ok'}>
                    {missed ? '▲' : '●'}
                  </span>
                  <span className="sr-only">{missed ? t('preview.missed') : t('preview.up')}:</span>
                  {t(`preview.${name}`)}
                </span>
                <span className="text-xs text-muted-foreground">{t(`preview.${line}`)}</span>
              </span>
              <HourBar hours={day(missed)} className="w-full" />
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">{t('preview.note')}</p>
      </CardContent>
    </Card>
  )
  const how = (
    <Card>
      <CardContent className="flex flex-col gap-2 text-sm">
        <h2 className="font-semibold">{t('how.title')}</h2>
        <ul className="flex list-disc flex-col gap-1.5 pl-4 text-muted-foreground">
          <li>{t('how.every')}</li>
          <li>
            {t('how.three', { minutes: wait })}{' '}
            <Link
              href={`/p/${project.slug}/settings/rules`}
              className="text-brand underline underline-offset-2"
            >
              {t('how.rules')}
            </Link>
          </li>
          <li>{t('how.extras')}</li>
          <li>{t('how.database')}</li>
        </ul>
      </CardContent>
    </Card>
  )
  const why = (
    <Card>
      <CardContent className="flex flex-col gap-2 text-sm">
        <h2 className="font-semibold">{t('why.title')}</h2>
        <p className="text-muted-foreground">{t('why.body')}</p>
        <p className="text-muted-foreground">{t('why.good')}</p>
      </CardContent>
    </Card>
  )

  return (
    <MonitorForm
      slug={project.slug}
      values={full}
      intervals={INTERVALS.map((value) => ({ value, label: duration(value) }))}
      timeouts={TIMEOUTS.map((value) => ({ value, label: t('timeoutValue', { count: value }) }))}
      slows={[...new Set<number>([...SLOWS, full.slowMs ?? 0])]
        .sort((a, b) => a - b)
        .map((value) => ({
          value,
          label:
            value === 0
              ? t('slowOff')
              : value < 1000
                ? t('slowMs', { count: value })
                : t('slowSeconds', { count: value / 1000 }),
        }))}
      graces={GRACES.map((value) => ({
        value,
        label: value === 0 ? tu('none') : duration(value),
      }))}
      heartbeatUrl={`${env.OCTADASH_INGEST_URL.replace(/\/$/, '')}/o/v1/hb/${token}`}
      cancelHref={`/p/${project.slug}/uptime`}
      labels={labels}
      sources={sources.map((s) => ({ id: s.id, name: s.name }))}
      products={products
        .filter((p) => p.id !== project.id)
        .map((p) => ({ id: p.id, name: p.name }))}
      aside={{ preview, how, why }}
    >
      {children}
    </MonitorForm>
  )
}
