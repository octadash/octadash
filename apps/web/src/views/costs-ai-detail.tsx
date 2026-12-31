import { AI_GROUPS, type AiGroup, LOOP_MODEL_CALLS, LOOP_TOOL_RUN } from '@octadash/db'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { InfoTip } from '@/components/info-tip'
import { PeriodLink } from '@/components/period-link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatMoney } from '@/lib/money'
import type { AiDetailData } from '@/server/costs'

const MODALITIES = new Set(['text', 'embedding', 'image', 'audio'])

/**
 * The AI calls taken apart: cost by feature, person, session, agent, customer
 * and kind of output; speed, cache and fallbacks per model; tools agents call.
 * A tab whose attribute no app sends says what to send instead of a table.
 */
export async function AiDetailCard({
  detail,
  several,
}: {
  detail: AiDetailData
  several: boolean
}) {
  const [t, format, locale] = await Promise.all([
    getTranslations('costsArea.aiDetail'),
    getFormatter(),
    getLocale(),
  ])
  const usd = (dollars: number) => formatMoney(dollars * 100, 'USD', locale)
  const ms = (value: number | null) =>
    value === null ? '–' : t('ms', { value: format.number(Math.round(value)) })
  const docs = `https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/send-data/ai#who-and-what`
  const productCell = (product: { name: string; slug: string }) =>
    several ? (
      <TableCell>
        <PeriodLink href={`/p/${product.slug}/costs`} className="font-medium hover:underline">
          {product.name}
        </PeriodLink>
      </TableCell>
    ) : null
  const productHead = several ? <TableHead>{t('product')}</TableHead> : null
  const empty = (text: string) => (
    <p className="py-4 text-sm text-muted-foreground">
      {text}{' '}
      <a href={docs} className="underline">
        {t('howToSend')}
      </a>
    </p>
  )
  const label = (group: AiGroup, key: string, name: string | null) => {
    if (!key) return <span className="text-muted-foreground">{t('notSaid')}</span>
    if (group === 'person') return <span className="font-mono text-xs">{key.slice(0, 12)}</span>
    if (group === 'modality') return MODALITIES.has(key) ? t(`modality.${key as 'text'}`) : key
    return (
      <span className="flex flex-col">
        <span className="font-medium">{name ?? key}</span>
        {name && <span className="text-xs text-muted-foreground">{key}</span>}
      </span>
    )
  }

  const groupTab = (group: AiGroup): ReactNode => {
    const rows = detail.groups[group]
    if (!rows.some((row) => row.key !== '')) return empty(t(`groups.${group}.empty`))
    return (
      <Table scrollLabel={t(`groups.${group}.tab`)}>
        <TableHeader>
          <TableRow>
            {productHead}
            <TableHead>{t(`groups.${group}.column`)}</TableHead>
            <TableHead className="text-right">{t('calls')}</TableHead>
            <TableHead className="text-right">{t('tokens')}</TableHead>
            <TableHead className="text-right">{t('cost')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={`${row.projectId}:${row.key}`}>
              {productCell(row.product)}
              <TableCell>{label(group, row.key, row.name)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {format.number(row.calls)}
                {row.errors > 0 && (
                  <span className="block text-xs text-error">
                    {t('errors', { count: row.errors })}
                  </span>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {format.number(row.inputTokens + row.outputTokens, { notation: 'compact' })}
              </TableCell>
              <TableCell className="text-right tabular-nums">{usd(row.cost)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    )
  }

  const speedTab = detail.performance.some((row) => row.latencyP50 !== null) ? (
    <Table scrollLabel={t('speed.tab')}>
      <TableHeader>
        <TableRow>
          {productHead}
          <TableHead>{t('speed.model')}</TableHead>
          <TableHead className="text-right">{t('speed.latency')}</TableHead>
          <TableHead className="text-right">{t('speed.firstToken')}</TableHead>
          <TableHead className="text-right">{t('speed.tokensPerSecond')}</TableHead>
          <TableHead className="text-right">{t('speed.cache')}</TableHead>
          <TableHead className="text-right">{t('speed.trouble')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {detail.performance.map((row) => (
          <TableRow key={`${row.projectId}:${row.model}`}>
            {productCell(row.product)}
            <TableCell>
              <span className="flex flex-col">
                <span className="font-medium">{row.model}</span>
                <span className="text-xs text-muted-foreground">
                  {t('callsCount', { count: row.calls })}
                </span>
              </span>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {ms(row.latencyP50)}
              {row.latencyP95 !== null && (
                <span className="block text-xs text-muted-foreground">
                  {t('speed.p95', { value: ms(row.latencyP95) })}
                </span>
              )}
            </TableCell>
            <TableCell className="text-right tabular-nums">{ms(row.firstTokenP50)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {row.tokensPerSecond === null
                ? '–'
                : format.number(row.tokensPerSecond, { maximumFractionDigits: 0 })}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {row.inputTokens > 0
                ? format.number(row.cacheReadTokens / row.inputTokens, {
                    style: 'percent',
                    maximumFractionDigits: 0,
                  })
                : '–'}
              {row.reasoningTokens > 0 && (
                <span className="block text-xs text-muted-foreground">
                  {t('speed.reasoning', {
                    count: format.number(row.reasoningTokens, { notation: 'compact' }),
                  })}
                </span>
              )}
            </TableCell>
            <TableCell className="text-right text-xs tabular-nums">
              {row.rateLimited + row.fallbacks + row.errors === 0 ? (
                <span className="text-muted-foreground">{t('speed.none')}</span>
              ) : (
                <span className="flex flex-col items-end">
                  {row.rateLimited > 0 && (
                    <span className="text-error">
                      {t('speed.rateLimited', { count: row.rateLimited })}
                    </span>
                  )}
                  {row.fallbacks > 0 && (
                    <span>{t('speed.fallbacks', { count: row.fallbacks })}</span>
                  )}
                  {row.errors > 0 && (
                    <span className="text-error">{t('errors', { count: row.errors })}</span>
                  )}
                </span>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ) : (
    empty(t('speed.empty'))
  )

  const toolsTab =
    detail.tools.length > 0 ? (
      <Table scrollLabel={t('tools.tab')}>
        <TableHeader>
          <TableRow>
            {productHead}
            <TableHead>{t('tools.tool')}</TableHead>
            <TableHead className="text-right">{t('calls')}</TableHead>
            <TableHead className="text-right">{t('tools.duration')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {detail.tools.map((row) => (
            <TableRow key={`${row.projectId}:${row.kind}:${row.tool}`}>
              {productCell(row.product)}
              <TableCell>
                <span className="flex flex-col">
                  <span className="font-medium">{row.tool}</span>
                  <span className="text-xs text-muted-foreground">{t(`tools.${row.kind}`)}</span>
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {format.number(row.calls)}
                {row.errors > 0 && (
                  <span className="block text-xs text-error">
                    {t('errors', { count: row.errors })}
                  </span>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {ms(row.durationP50)}
                {row.durationP95 !== null && (
                  <span className="block text-xs text-muted-foreground">
                    {t('speed.p95', { value: ms(row.durationP95) })}
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    ) : (
      empty(t('tools.empty'))
    )

  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' })
  const share = (part: number, whole: number) =>
    whole > 0 ? format.number(part / whole, { style: 'percent', maximumFractionDigits: 1 }) : '–'
  const promptsTab = detail.prompts.some((row) => row.version || row.prompt) ? (
    <Table scrollLabel={t('prompts.tab')}>
      <TableHeader>
        <TableRow>
          {productHead}
          <TableHead>{t('prompts.version')}</TableHead>
          <TableHead>{t('speed.model')}</TableHead>
          <TableHead className="text-right">{t('calls')}</TableHead>
          <TableHead className="text-right">{t('prompts.perCall')}</TableHead>
          <TableHead className="text-right">{t('speed.latency')}</TableHead>
          <TableHead className="text-right">{t('prompts.ratings')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {detail.prompts.map((row) => {
          const rated = row.good + row.bad
          return (
            <TableRow
              key={`${row.projectId}:${row.feature}:${row.prompt}:${row.version}:${row.model}`}
            >
              {productCell(row.product)}
              <TableCell>
                <span className="flex flex-col">
                  <span className="font-medium">
                    {row.prompt || row.feature || (
                      <span className="text-muted-foreground">{t('notSaid')}</span>
                    )}
                    {row.version ? ` · ${row.version}` : ''}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {row.prompt && row.feature ? `${row.feature} · ` : ''}
                    {t('prompts.since', { day: date.format(row.firstAt) })}
                  </span>
                </span>
              </TableCell>
              <TableCell>{row.model}</TableCell>
              <TableCell className="text-right tabular-nums">
                {format.number(row.calls)}
                {row.errors > 0 && (
                  <span className="block text-xs text-error">
                    {t('prompts.errorShare', { share: share(row.errors, row.calls) })}
                  </span>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {row.calls > 0 ? usd(row.cost / row.calls) : '–'}
              </TableCell>
              <TableCell className="text-right tabular-nums">{ms(row.latencyP50)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {rated > 0 ? (
                  <span className="flex flex-col items-end">
                    <span className={row.bad > row.good ? 'text-error' : undefined}>
                      {t('prompts.bad', { share: share(row.bad, rated) })}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t('prompts.rated', { good: row.good, bad: row.bad })}
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">–</span>
                )}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  ) : (
    empty(t('prompts.empty'))
  )

  const loopsTab =
    detail.loops.length > 0 ? (
      <Table scrollLabel={t('loops.tab')}>
        <TableHeader>
          <TableRow>
            {productHead}
            <TableHead>{t('loops.what')}</TableHead>
            <TableHead className="text-right">{t('loops.when')}</TableHead>
            <TableHead className="text-right">{t('cost')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {detail.loops.map((row) => (
            <TableRow key={`${row.projectId}:${row.traceId}`}>
              {productCell(row.product)}
              <TableCell>
                <span className="flex flex-col">
                  <span className="font-medium">
                    {t(`loops.${row.kind}`, { name: row.name, times: row.times })}
                  </span>
                  <Link
                    href={`/p/${row.product.slug}/logs/traces/${row.traceId}?at=${encodeURIComponent(row.startedAt.toISOString())}`}
                    className="text-xs text-muted-foreground underline"
                  >
                    {t('loops.trace')}
                  </Link>
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {date.format(row.startedAt)}
              </TableCell>
              <TableCell className="text-right tabular-nums">{usd(row.cost)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    ) : (
      <p className="py-4 text-sm text-muted-foreground">
        {t('loops.empty', { run: LOOP_TOOL_RUN, calls: LOOP_MODEL_CALLS })}
      </p>
    )

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          <h2 className="flex items-center gap-1 text-base font-semibold">
            {t('title')}
            <InfoTip label={t('infoLabel')} title={t('title')}>
              {t('info')}
            </InfoTip>
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="feature" className="min-w-0">
          <TabsList className="flex h-auto flex-wrap justify-start">
            {AI_GROUPS.map((group) => (
              <TabsTrigger key={group} value={group}>
                {t(`groups.${group}.tab`)}
              </TabsTrigger>
            ))}
            <TabsTrigger value="speed">{t('speed.tab')}</TabsTrigger>
            <TabsTrigger value="tools">{t('tools.tab')}</TabsTrigger>
            <TabsTrigger value="prompts">{t('prompts.tab')}</TabsTrigger>
            <TabsTrigger value="loops">
              {t('loops.tab')}
              {detail.loops.length > 0 ? ` (${detail.loops.length})` : ''}
            </TabsTrigger>
          </TabsList>
          {AI_GROUPS.map((group) => (
            <TabsContent key={group} value={group} className="min-w-0">
              {groupTab(group)}
            </TabsContent>
          ))}
          <TabsContent value="speed" className="min-w-0">
            {speedTab}
          </TabsContent>
          <TabsContent value="tools" className="min-w-0">
            {toolsTab}
          </TabsContent>
          <TabsContent value="prompts" className="min-w-0">
            {promptsTab}
          </TabsContent>
          <TabsContent value="loops" className="min-w-0">
            {loopsTab}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}
