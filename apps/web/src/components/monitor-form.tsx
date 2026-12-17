'use client'

import { STATUS_PROVIDERS } from '@octadash/uptime/status-page'
import { DNS_TYPES, sipOptions } from '@octadash/uptime/target'
import { ChevronDownIcon, CircleCheckIcon, TriangleAlertIcon } from 'lucide-react'
import Link from 'next/link'
import { startTransition, useActionState, useId, useState } from 'react'
import {
  type CheckNowState,
  checkNowAction,
  createMonitorAction,
  updateMonitorAction,
} from '@/actions/monitors'
import { ActionForm } from './action-form'
import { Option, OptionGroup } from './choice'
import { CodeTabs } from './code-tabs'
import { CopyField } from './copy-field'
import { Field } from './field'
import { HealthSnippets, heartbeatSnippets } from './health-snippets'
import { InfoTip } from './info-tip'
import { StatusParts, type StatusPartsLabels } from './status-parts'
import { SubmitButton } from './submit-button'
import { Button } from './ui/button'
import { Card, CardContent } from './ui/card'
import { Checkbox } from './ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { Input } from './ui/input'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Textarea } from './ui/textarea'

export type MonitorKind =
  'site' | 'health' | 'heartbeat' | 'tcp' | 'udp' | 'status' | 'dns' | 'ping'
/** The choices shown: TCP and UDP are one choice, with the protocol under it. */
type Choice = 'site' | 'health' | 'heartbeat' | 'port' | 'status' | 'dns' | 'ping'
const choiceOf = (kind: MonitorKind): Choice => (kind === 'tcp' || kind === 'udp' ? 'port' : kind)
type Expect = 'interval' | 'daily' | 'cron'

export interface MonitorFormValues {
  id?: string
  name: string
  kind: MonitorKind
  url: string
  /** TCP and UDP: where to connect. */
  host: string
  port: string
  /** DNS: the record type asked for (the name is `host`). */
  recordType: string
  /** TCP and UDP: what is sent. */
  payload: string
  /** Text the answer must contain, or with `keywordAbsent` must not. */
  keyword: string
  keywordAbsent: boolean
  interval: number
  timeout: number
  grace: number
  /** Heartbeats: "0 3 * * *" or null for every interval. */
  schedule: string | null
  token: string
  /** The product's source this monitor checks ("Docs"), or null. */
  sourceId: string | null
  /** What to do when it goes down, shown on its emergency. */
  runbook: string
  /** Sites and /health: answers slower than this (ms) count as slow; null: no line. */
  slowMs: number | null
  /** Provider status: the other products that use this provider. */
  usedBy?: string[]
  /** Status pages: the parts the product uses; empty for the whole page. */
  statusParts: string[]
}

export interface MonitorFormLabels {
  what: string
  kinds: Record<Choice, { label: string; hint: string }>
  name: string
  /** With {name} replaced as the person types. */
  nameHint: string
  url: string
  urlHint: Record<'site' | 'health' | 'status', string>
  /** Provider status: which provider, or another status page. */
  provider: string
  providerHint: string
  providerOther: string
  parts: StatusPartsLabels
  protocol: string
  host: string
  hostHint: string
  portNumber: string
  recordType: string
  dnsName: string
  dnsNameHint: string
  dnsExpected: string
  dnsExpectedHint: string
  dnsInfo: { label: string; body: string }
  pingHostHint: string
  pingInfo: { label: string; body: string }
  payload: string
  payloadHint: Record<'tcp' | 'udp', string>
  payloadInfo: { label: string; body: string }
  sip: string
  keyword: string
  keywordHintPort: string
  pageText: string
  keywordModes: Record<'contains' | 'absent', string>
  keywordText: string
  keywordPageHint: string
  homeTitle: string
  homeMore: string
  homeBody: string
  source: string
  sourceHint: string
  sourceNone: string
  sourceInfo: { label: string; body: string }
  usedBy: string
  usedByInfo: { label: string; body: string }
  snippetsTitle: string
  framework: string
  runner: string
  other: string
  every: string
  timeout: string
  checkNow: string
  expected: string
  expectedHint: string
  expectModes: Record<Expect, string>
  at: string
  cron: string
  cronHint: string
  grace: string
  graceHint: string
  graceInfo: { label: string; title: string; body: string }
  callTitle: string
  failHint: string
  runbook: string
  runbookHint: string
  runbookInfo: { label: string; body: string }
  slow: string
  slowInfo: { label: string; body: string }
  submit: string
  cancel: string
  copy: string
  copied: string
}

/** "0 3 * * *" → "03:00"; anything else is a cron expression. */
function dailyTime(schedule: string | null): string | null {
  const match = schedule?.match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/)
  if (!match) return null
  return `${match[2]?.padStart(2, '0')}:${match[1]?.padStart(2, '0')}`
}

/**
 * Adds or edits a monitor, as closed in the Uptime canvas: the type as a
 * single choice, the address with a warning when it is the home page, "Check
 * now" before saving, and for heartbeats the schedule, the grace and the
 * address to call, shown before saving.
 */
export function MonitorForm({
  slug,
  values,
  intervals,
  timeouts,
  slows,
  graces,
  heartbeatUrl,
  cancelHref,
  labels,
  sources,
  products = [],
  children,
  aside,
}: {
  slug: string
  values: MonitorFormValues
  intervals: { value: number; label: string }[]
  timeouts: { value: number; label: string }[]
  /** "Slow above" choices in milliseconds; 0 is "No line". */
  slows: { value: number; label: string }[]
  graces: { value: number; label: string }[]
  heartbeatUrl: string
  cancelHref: string
  labels: MonitorFormLabels
  /** The product's sources, for the optional "Source" field. */
  sources: { id: string; name: string }[]
  /** The organization's other products, for "Products that use it" on a provider monitor. */
  products?: { id: string; name: string }[]
  /** Shown under the heartbeat address: whether calls arrive. */
  children?: React.ReactNode
  /** The right column: an example, then how checks work or why heartbeats. */
  aside: { preview: React.ReactNode; how: React.ReactNode; why: React.ReactNode }
}) {
  const editing = Boolean(values.id)
  const [kind, setKind] = useState<MonitorKind>(values.kind)
  const [name, setName] = useState(values.name)
  const [url, setUrl] = useState(values.url)
  const knownProvider = (address: string) =>
    STATUS_PROVIDERS.find((provider) => provider.url === address)?.key ?? 'other'
  const [provider, setProvider] = useState<string>(
    values.kind === 'status' ? knownProvider(values.url) : STATUS_PROVIDERS[0].key,
  )
  const [host, setHost] = useState(values.host)
  const [port, setPort] = useState(values.port)
  const [recordType, setRecordType] = useState(values.recordType)
  const [payload, setPayload] = useState(values.payload)
  const [keyword, setKeyword] = useState(values.keyword)
  const [keywordAbsent, setKeywordAbsent] = useState(values.keywordAbsent)
  const [interval, setIntervalValue] = useState(String(values.interval))
  const [timeout, setTimeoutValue] = useState(String(values.timeout))
  const daily = dailyTime(values.schedule)
  const [expect, setExpect] = useState<Expect>(
    values.schedule ? (daily ? 'daily' : 'cron') : 'interval',
  )
  const [check, checkAction, checking] = useActionState<CheckNowState, FormData>(
    checkNowAction,
    undefined,
  )
  const home = kind === 'site' && isHomePage(url)
  const choice = choiceOf(kind)
  const portKind = kind === 'tcp' || kind === 'udp'
  const checkNow = (event: React.MouseEvent<HTMLButtonElement>) => {
    const data = new FormData()
    // The status parts chosen, as the form will send them.
    for (const input of event.currentTarget.form?.querySelectorAll<HTMLInputElement>(
      'input[name="statusPart"]',
    ) ?? [])
      data.append('statusPart', input.value)
    data.set('kind', kind)
    data.set('timeout', timeout)
    data.set('url', url)
    data.set('host', host)
    data.set('port', port)
    data.set('recordType', recordType)
    data.set('payload', payload)
    data.set('keyword', keyword)
    data.set('keywordMode', keywordAbsent ? 'absent' : 'contains')
    startTransition(() => checkAction(data))
  }
  const ready = portKind
    ? Boolean(host.trim() && port.trim())
    : kind === 'dns' || kind === 'ping'
      ? Boolean(host.trim())
      : Boolean(url.trim())
  /** Picking a provider fills its address, and its name while the name was not typed. */
  const pickProvider = (key: string) => {
    setProvider(key)
    const found = STATUS_PROVIDERS.find((p) => p.key === key)
    if (!found) return
    setUrl(found.url)
    const typed =
      name &&
      name !== labels.kinds[choice].label &&
      name !== labels.kinds.status.label &&
      !STATUS_PROVIDERS.some((p) => p.name === name)
    if (!typed) setName(found.name)
    // A status page changes slowly: every 5 minutes is plenty.
    if (interval === '60') setIntervalValue('300')
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Card>
        <CardContent>
          <ActionForm
            action={editing ? updateMonitorAction : createMonitorAction}
            className="flex flex-col gap-5"
          >
            <input type="hidden" name="slug" value={slug} />
            {values.id && <input type="hidden" name="monitorId" value={values.id} />}
            <input type="hidden" name="token" value={values.token} />

            <OptionGroup legend={labels.what}>
              {(['site', 'health', 'heartbeat', 'port', 'status', 'dns', 'ping'] as const).map(
                (option) => (
                  <Option
                    key={option}
                    name="choice"
                    value={option}
                    checked={choice === option}
                    disabled={editing && choice !== option}
                    onChange={() => {
                      if (!name || name === labels.kinds[choice].label)
                        setName(labels.kinds[option].label)
                      setKind(option === 'port' ? 'tcp' : option)
                      if (option === 'status') pickProvider(provider)
                    }}
                  >
                    <span className="flex flex-col items-start gap-0.5 py-0.5">
                      <span>{labels.kinds[option].label}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {labels.kinds[option].hint}
                      </span>
                    </span>
                  </Option>
                ),
              )}
            </OptionGroup>
            <input type="hidden" name="kind" value={kind} />

            <Field
              label={labels.name}
              hint={labels.nameHint.replace('{name}', name || labels.kinds[choice].label)}
            >
              <Input
                name="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                required
              />
            </Field>

            {sources.length > 0 && (
              <Field
                label={labels.source}
                hint={labels.sourceHint}
                info={{
                  label: labels.sourceInfo.label,
                  title: labels.source,
                  body: labels.sourceInfo.body,
                }}
              >
                <NativeSelect name="source" defaultValue={values.sourceId ?? ''} className="w-60">
                  <NativeSelectOption value="">{labels.sourceNone}</NativeSelectOption>
                  {sources.map((source) => (
                    <NativeSelectOption key={source.id} value={source.id}>
                      {source.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}

            {kind !== 'heartbeat' ? (
              <>
                {kind === 'ping' ? (
                  <Field
                    label={labels.host}
                    hint={labels.pingHostHint}
                    info={{
                      label: labels.pingInfo.label,
                      title: labels.kinds.ping.label,
                      body: labels.pingInfo.body,
                    }}
                  >
                    <Input
                      name="host"
                      value={host}
                      onChange={(event) => setHost(event.target.value)}
                      placeholder="pagebird.com"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </Field>
                ) : kind === 'dns' ? (
                  <>
                    <div className="flex flex-wrap items-start gap-4">
                      <Field
                        label={labels.dnsName}
                        hint={labels.dnsNameHint}
                        className="min-w-56 flex-1"
                        info={{
                          label: labels.dnsInfo.label,
                          title: labels.kinds.dns.label,
                          body: labels.dnsInfo.body,
                        }}
                      >
                        <Input
                          name="host"
                          value={host}
                          onChange={(event) => setHost(event.target.value)}
                          placeholder="pagebird.com"
                          autoComplete="off"
                          spellCheck={false}
                          required
                        />
                      </Field>
                      <Field label={labels.recordType}>
                        <NativeSelect
                          name="recordType"
                          value={recordType}
                          onChange={(event) => setRecordType(event.target.value)}
                          className="w-28"
                        >
                          {DNS_TYPES.map((type) => (
                            <NativeSelectOption key={type} value={type}>
                              {type}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </Field>
                    </div>
                    <Field label={labels.dnsExpected} hint={labels.dnsExpectedHint}>
                      <Input
                        name="keyword"
                        value={keyword}
                        onChange={(event) => setKeyword(event.target.value)}
                        placeholder={recordType === 'MX' ? 'mx1.pagebird.com' : '203.0.113.10'}
                        maxLength={200}
                        autoComplete="off"
                        spellCheck={false}
                        className="font-mono"
                      />
                    </Field>
                  </>
                ) : portKind ? (
                  <>
                    <div className="flex flex-wrap items-start gap-4">
                      <Field label={labels.protocol}>
                        <NativeSelect
                          value={kind}
                          onChange={(event) => setKind(event.target.value as 'tcp' | 'udp')}
                          disabled={editing}
                          className="w-28"
                        >
                          <NativeSelectOption value="tcp">TCP</NativeSelectOption>
                          <NativeSelectOption value="udp">UDP</NativeSelectOption>
                        </NativeSelect>
                      </Field>
                      <Field label={labels.host} hint={labels.hostHint} className="min-w-56 flex-1">
                        <Input
                          name="host"
                          value={host}
                          onChange={(event) => setHost(event.target.value)}
                          placeholder="voice.example.com"
                          autoComplete="off"
                          spellCheck={false}
                          required
                        />
                      </Field>
                      <Field label={labels.portNumber}>
                        <Input
                          name="port"
                          value={port}
                          onChange={(event) => setPort(event.target.value.replace(/\D/g, ''))}
                          placeholder={kind === 'udp' ? '5060' : '443'}
                          inputMode="numeric"
                          maxLength={5}
                          className="w-24"
                          required
                        />
                      </Field>
                    </div>
                    <Field
                      label={labels.payload}
                      hint={labels.payloadHint[kind]}
                      info={{
                        label: labels.payloadInfo.label,
                        title: labels.payload,
                        body: labels.payloadInfo.body,
                      }}
                    >
                      <Textarea
                        name="payload"
                        value={payload}
                        onChange={(event) => setPayload(event.target.value)}
                        rows={kind === 'udp' ? 6 : 2}
                        maxLength={2000}
                        spellCheck={false}
                        className="font-mono text-xs"
                      />
                    </Field>
                    {kind === 'udp' && (
                      <div className="-mt-3">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!host.trim() || !port.trim()}
                          onClick={() => {
                            setPayload(sipOptions(host.trim(), Number(port)))
                            if (!keyword) setKeyword('SIP/2.0')
                          }}
                        >
                          {labels.sip}
                        </Button>
                      </div>
                    )}
                    <Field label={labels.keyword} hint={labels.keywordHintPort}>
                      <Input
                        name="keyword"
                        value={keyword}
                        onChange={(event) => setKeyword(event.target.value)}
                        maxLength={200}
                        autoComplete="off"
                        spellCheck={false}
                        className="font-mono"
                      />
                    </Field>
                  </>
                ) : kind === 'status' ? (
                  <>
                    <Field label={labels.provider} hint={labels.providerHint}>
                      <NativeSelect
                        value={provider}
                        onChange={(event) => pickProvider(event.target.value)}
                        disabled={editing}
                        className="w-60"
                      >
                        {STATUS_PROVIDERS.map((p) => (
                          <NativeSelectOption key={p.key} value={p.key}>
                            {p.name}
                          </NativeSelectOption>
                        ))}
                        <NativeSelectOption value="other">
                          {labels.providerOther}
                        </NativeSelectOption>
                      </NativeSelect>
                    </Field>
                    {products.length > 0 && (
                      <fieldset className="flex flex-col gap-1.5">
                        <legend className="mb-1.5 flex items-center gap-1 text-sm font-medium">
                          {labels.usedBy}
                          <InfoTip label={labels.usedByInfo.label} title={labels.usedBy}>
                            {labels.usedByInfo.body}
                          </InfoTip>
                        </legend>
                        <ul className="grid gap-2 sm:grid-cols-2">
                          {products.map((product) => (
                            <UsedByOption
                              key={product.id}
                              product={product}
                              checked={values.usedBy?.includes(product.id) ?? false}
                            />
                          ))}
                        </ul>
                      </fieldset>
                    )}
                    {provider === 'other' ? (
                      <Field label={labels.url} hint={labels.urlHint.status}>
                        <Input
                          name="url"
                          value={url}
                          onChange={(event) => setUrl(event.target.value)}
                          placeholder="https://status.example.com/api/v2/summary.json"
                          inputMode="url"
                          autoComplete="off"
                          required
                        />
                      </Field>
                    ) : (
                      <input type="hidden" name="url" value={url} />
                    )}
                    <StatusParts
                      key={provider}
                      url={url}
                      initial={provider === knownProvider(values.url) ? values.statusParts : []}
                      labels={labels.parts}
                    />
                  </>
                ) : (
                  <Field label={labels.url} hint={labels.urlHint[kind]}>
                    <Input
                      name="url"
                      value={url}
                      onChange={(event) => setUrl(event.target.value)}
                      placeholder={
                        kind === 'health' ? 'https://api.example.com/health' : 'https://example.com'
                      }
                      inputMode="url"
                      autoComplete="off"
                      required
                    />
                  </Field>
                )}

                {!portKind && kind !== 'status' && kind !== 'dns' && kind !== 'ping' && (
                  <fieldset className="flex flex-col gap-1.5">
                    <legend className="mb-1.5 text-sm font-medium">{labels.pageText}</legend>
                    <div className="flex flex-wrap items-center gap-2">
                      <NativeSelect
                        name="keywordMode"
                        value={keywordAbsent ? 'absent' : 'contains'}
                        onChange={(event) => setKeywordAbsent(event.target.value === 'absent')}
                        aria-label={labels.pageText}
                        className="w-44"
                      >
                        <NativeSelectOption value="contains">
                          {labels.keywordModes.contains}
                        </NativeSelectOption>
                        <NativeSelectOption value="absent">
                          {labels.keywordModes.absent}
                        </NativeSelectOption>
                      </NativeSelect>
                      <Input
                        name="keyword"
                        value={keyword}
                        onChange={(event) => setKeyword(event.target.value)}
                        aria-label={labels.keywordText}
                        placeholder={labels.keywordText}
                        maxLength={200}
                        autoComplete="off"
                        className="min-w-48 flex-1"
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">{labels.keywordPageHint}</p>
                  </fieldset>
                )}

                {home && (
                  <Collapsible className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <TriangleAlertIcon className="size-4 shrink-0 text-warn" aria-hidden />
                      <p className="flex-1 font-medium">{labels.homeTitle}</p>
                      <CollapsibleTrigger asChild>
                        <Button type="button" variant="ghost" size="sm" className="group -mr-1">
                          {labels.homeMore}
                          <ChevronDownIcon
                            className="transition-transform group-data-[state=open]:rotate-180"
                            aria-hidden
                          />
                        </Button>
                      </CollapsibleTrigger>
                    </div>
                    <CollapsibleContent className="flex flex-col gap-3 pt-2 pb-2">
                      <p className="text-muted-foreground">{labels.homeBody}</p>
                      <p className="font-medium">{labels.snippetsTitle}</p>
                      <HealthSnippets
                        copy={labels.copy}
                        copied={labels.copied}
                        label={labels.framework}
                        other={labels.other}
                      />
                    </CollapsibleContent>
                  </Collapsible>
                )}

                <div className="flex flex-wrap items-end gap-4">
                  <Field label={labels.every}>
                    <NativeSelect
                      name="interval"
                      value={interval}
                      onChange={(event) => setIntervalValue(event.target.value)}
                      className="w-40"
                    >
                      {intervals
                        .filter((option) => option.value >= 60 && option.value <= 3600)
                        .map((option) => (
                          <NativeSelectOption key={option.value} value={String(option.value)}>
                            {option.label}
                          </NativeSelectOption>
                        ))}
                    </NativeSelect>
                  </Field>
                  <Field label={labels.timeout}>
                    <NativeSelect
                      name="timeout"
                      value={timeout}
                      onChange={(event) => setTimeoutValue(event.target.value)}
                      className="w-36"
                    >
                      {timeouts.map((option) => (
                        <NativeSelectOption key={option.value} value={String(option.value)}>
                          {option.label}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                  {(kind === 'site' || kind === 'health') && (
                    <Field
                      label={labels.slow}
                      info={{ label: labels.slowInfo.label, body: labels.slowInfo.body }}
                    >
                      <NativeSelect
                        name="slow"
                        defaultValue={String(values.slowMs ?? 0)}
                        className="w-36"
                      >
                        {slows.map((option) => (
                          <NativeSelectOption key={option.value} value={String(option.value)}>
                            {option.label}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </Field>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={checking || !ready}
                    onClick={checkNow}
                  >
                    {labels.checkNow}
                  </Button>
                </div>
                <p role="status" className="-mt-2 flex items-center gap-1.5 text-sm">
                  {check && !checking && (
                    <>
                      {check.ok ? (
                        <CircleCheckIcon className="size-4 shrink-0 text-ok" aria-hidden />
                      ) : (
                        <TriangleAlertIcon className="size-4 shrink-0 text-error" aria-hidden />
                      )}
                      <span className={check.ok ? 'text-ok' : 'text-error'}>{check.text}</span>
                    </>
                  )}
                </p>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-end gap-4">
                  <Field label={labels.expected}>
                    <NativeSelect
                      name="expect"
                      value={expect}
                      onChange={(event) => setExpect(event.target.value as Expect)}
                      className="w-44"
                    >
                      {(['interval', 'daily', 'cron'] as const).map((mode) => (
                        <NativeSelectOption key={mode} value={mode}>
                          {labels.expectModes[mode]}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                  {expect === 'interval' && (
                    <Field label={labels.every}>
                      <NativeSelect
                        name="interval"
                        defaultValue={String(values.interval)}
                        className="w-40"
                      >
                        {intervals.map((option) => (
                          <NativeSelectOption key={option.value} value={String(option.value)}>
                            {option.label}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </Field>
                  )}
                  {expect === 'daily' && (
                    <Field label={labels.at}>
                      <Input
                        name="at"
                        type="time"
                        defaultValue={daily ?? '03:00'}
                        className="w-32"
                        required
                      />
                    </Field>
                  )}
                  {expect === 'cron' && (
                    <Field label={labels.cron} hint={labels.cronHint}>
                      <Input
                        name="cron"
                        defaultValue={daily ? '' : (values.schedule ?? '')}
                        placeholder="0 3 * * *"
                        className="w-48 font-mono"
                        autoComplete="off"
                        required
                      />
                    </Field>
                  )}
                  {expect !== 'interval' && <input type="hidden" name="interval" value="86400" />}
                </div>
                <p className="-mt-3 text-xs text-muted-foreground">{labels.expectedHint}</p>

                <Field
                  label={labels.grace}
                  hint={labels.graceHint}
                  info={{
                    label: labels.graceInfo.label,
                    title: labels.graceInfo.title,
                    body: labels.graceInfo.body,
                  }}
                >
                  <NativeSelect name="grace" defaultValue={String(values.grace)} className="w-40">
                    {graces.map((option) => (
                      <NativeSelectOption key={option.value} value={String(option.value)}>
                        {option.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>

                <section aria-labelledby="call-title" className="flex flex-col gap-2">
                  <h2 id="call-title" className="text-sm font-medium">
                    {labels.callTitle}
                  </h2>
                  <CopyField
                    value={heartbeatUrl}
                    copyLabel={labels.copy}
                    copiedLabel={labels.copied}
                  />
                  <p className="text-xs text-muted-foreground">{labels.failHint}</p>
                  <CodeTabs
                    tabs={heartbeatSnippets(heartbeatUrl, labels.other)}
                    label={labels.runner}
                    copy={labels.copy}
                    copied={labels.copied}
                  />
                  {children}
                </section>
              </>
            )}

            <Field
              label={labels.runbook}
              hint={labels.runbookHint}
              info={{ label: labels.runbookInfo.label, body: labels.runbookInfo.body }}
            >
              <Textarea
                name="runbook"
                defaultValue={values.runbook}
                maxLength={4000}
                className="min-h-28"
              />
            </Field>

            <div className="flex justify-end gap-2 border-t border-border pt-4">
              <Button variant="ghost" asChild>
                <Link href={cancelHref}>{labels.cancel}</Link>
              </Button>
              <SubmitButton>{labels.submit}</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>
      <div className="flex flex-col gap-4">
        {aside.preview}
        {kind === 'heartbeat' ? aside.why : aside.how}
      </div>
    </div>
  )
}

/** The site's root: "https://acme.com" or "https://acme.com/". */
function isHomePage(value: string): boolean {
  const text = value.trim()
  if (!text) return false
  try {
    const url = new URL(/^https?:\/\//.test(text) ? text : `https://${text}`)
    return (url.pathname === '/' || url.pathname === '') && !url.search
  } catch {
    return false
  }
}

/** One product that may use the provider: a checkbox sent as `usedBy`. */
function UsedByOption({
  product,
  checked,
}: {
  product: { id: string; name: string }
  checked: boolean
}) {
  const id = useId()
  return (
    <li className="flex items-center gap-2">
      <Checkbox id={id} name="usedBy" value={product.id} defaultChecked={checked} />
      <label htmlFor={id} className="text-sm">
        {product.name}
      </label>
    </li>
  )
}
