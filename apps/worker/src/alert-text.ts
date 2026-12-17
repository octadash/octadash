import { TAKE_LINK_TTL_MS, takeLinkUrl } from '@octadash/core'
import { formatMoney } from '@octadash/core/money'
import { type IncidentKind, NOTICE_KINDS, type PendingIncident } from '@octadash/db'
import { type AlertMessage, type ChatButtonLabels, coolifyStatus } from '@octadash/integrations'
import { type FailureKey, failureOf } from '@octadash/uptime/failure'

/**
 * The words of every alert, in each language a channel can be set to. Alerts
 * leave the panel, so they cannot use its message files; this is the worker's
 * own small dictionary. Times are relative ("for 7 min"): the reader's time
 * zone is unknown and the channel shows when the message arrived.
 */
export type AlertLocale = 'en' | 'pt-BR'

/** The platform's status words ("exited:unhealthy") as one word the dictionary knows. */
function containerWord(status: string): string {
  const { state, health } = coolifyStatus(status)
  return state === 'running' && health === 'unhealthy' ? 'unhealthy' : state
}

export function alertLocale(value: string): AlertLocale {
  return value === 'pt-BR' ? 'pt-BR' : 'en'
}

type Severity = 'critical' | 'high' | 'medium' | 'low'

/** The Portuguese severity, singular and plural. */
const SEVERITY_PT: Record<Severity, [string, string]> = {
  critical: ['crítico', 'críticos'],
  high: ['alto', 'altos'],
  medium: ['médio', 'médios'],
  low: ['baixo', 'baixos'],
}

interface Words {
  down: (monitor: string) => string
  up: (monitor: string) => string
  missed: (monitor: string) => string
  /** A provider's status page reports an outage. */
  provider: (monitor: string) => string
  cert: (monitor: string, days: number) => string
  certRenewed: (monitor: string) => string
  slow: (monitor: string) => string
  slowDetail: (ms: string, line: string, checks: number) => string
  fast: (monitor: string) => string
  dnsChanged: (monitor: string) => string
  dnsChangedDetail: (before: string, after: string) => string
  domain: (product: string, domain: string, days: number) => string
  domainRenewed: (product: string, domain: string) => string
  spike: (product: string, count: number, minutes: number) => string
  spikeNormal: (normal: number) => string
  spikeTop: (issue: string, count: number) => string
  spikeOver: (product: string) => string
  spikeLasted: (duration: string) => string
  newIssue: (product: string) => string
  newIssues: (count: number) => string
  newIssueWhere: (culprit: string) => string
  stopped: (product: string, event: string) => string
  stoppedFor: (duration: string, normal: number) => string
  stoppedBack: (product: string, event: string) => string
  stoppedLasted: (duration: string) => string
  serviceSilent: (product: string, service: string) => string
  serviceSilentFor: (duration: string, normal: number) => string
  serviceSilentLongest: (duration: string, longest: number) => string
  serviceSilentFixed: (duration: string, minutes: number) => string
  serviceBack: (product: string, service: string) => string
  serviceLasted: (duration: string) => string
  containerDown: (product: string, name: string) => string
  containerDownStatus: (platform: string, state: string, status: string) => string
  containerBack: (product: string, name: string) => string
  containerLasted: (duration: string) => string
  restarting: (product: string, name: string) => string
  restartingCount: (count: number, reason: string) => string
  restartingGaveUp: (platform: string) => string
  diskFilling: (product: string, name: string) => string
  diskFillingDetail: (percent: number, hoursLeft: number | null, perDay: number) => string
  diskBack: (product: string, name: string) => string
  deployFailed: (product: string, name: string) => string
  deployFailedDetail: (commit: string) => string
  deployBack: (product: string, name: string) => string
  deployErrors: (product: string, what: string) => string
  spikeAfterDeploy: (what: string, minutes: number) => string
  deployErrorsDetail: (after: number, before: number, minutes: number, fresh: number) => string
  deployErrorsOver: (product: string, what: string) => string
  deploySignups: (product: string, what: string) => string
  deploySignupsDetail: (count: number, expected: number, hours: number) => string
  deploySignupsOver: (product: string, what: string) => string
  deploySecurity: (product: string, what: string, count: number) => string
  deploySecurityOver: (product: string, what: string) => string
  deploySecurityMay: string
  trafficNoSignups: (product: string, hours: number) => string
  trafficNoSignupsDetail: (views: number, usual: number, expected: number) => string
  trafficNoSignupsOver: (product: string) => string
  trafficNoCharges: (product: string, hours: number) => string
  trafficNoChargesDetail: (views: number, usual: number, expected: number) => string
  trafficNoChargesOver: (product: string) => string
  chargesLasted: (duration: string) => string
  churnErrors: (product: string, hit: number, count: number) => string
  churnErrorsDetail: (percent: number, usual: number, issues: string) => string
  churnErrorsOver: (product: string) => string
  aiRevenue: (product: string, rise: number) => string
  aiRevenueDetail: (ai: string, usual: string, revenueRise: number, share: number | null) => string
  aiRevenueOver: (product: string) => string
  logAlert: (product: string, search: string) => string
  logAlertLines: (count: number, minutes: number) => string
  logAlertOver: (product: string, search: string) => string
  logAlertQuiet: (minutes: number) => string
  eventAlert: (product: string, alert: string) => string
  eventAlertValue: (
    what: string,
    value: string,
    minutes: number,
    comparison: 'at_least' | 'fewer_than',
    threshold: string,
  ) => string
  eventAlertSum: (property: string, event: string) => string
  eventAlertOver: (product: string, alert: string) => string
  eventAlertLasted: (duration: string) => string
  metricAlert: (product: string, alert: string, group: string) => string
  metricAlertValue: (
    metric: string,
    value: string,
    minutes: number,
    comparison: 'above' | 'below',
    threshold: string,
  ) => string
  metricAlertOver: (product: string, alert: string, group: string) => string
  paymentsFailing: (product: string, percent: number) => string
  paymentsFailed: (failed: number, total: number, minutes: number) => string
  paymentsBack: (product: string) => string
  paymentsLasted: (duration: string) => string
  runaway: (product: string, times: number) => string
  runawaySpent: (spent: string, normal: string) => string
  runawayOver: (product: string) => string
  runawayLasted: (duration: string) => string
  freeTierNear: (product: string, name: string, percent: number) => string
  freeTierOver: (product: string, name: string) => string
  freeTierUsed: (used: string, free: string, renews: string) => string
  freeTierRenewed: (name: string) => string
  budgetNear: (product: string, forecast: string, budget: string) => string
  budgetOver: (product: string, forecast: string, budget: string) => string
  budgetSpent: (spent: string, warn: number) => string
  budgetBack: (product: string) => string
  signupsDropped: (product: string, percent: number) => string
  signupsCount: (count: number, expected: number) => string
  signupsBack: (product: string) => string
  signupsLasted: (duration: string) => string
  inactiveRose: (product: string, percent: number) => string
  inactiveCount: (count: number, expected: number, days: number) => string
  inactiveBack: (product: string) => string
  logVolume: (product: string, count: number, minutes: number) => string
  logVolumeNormal: (normal: number) => string
  logErrors: (product: string, share: number, minutes: number) => string
  logErrorsNormal: (errors: number, normalShare: number) => string
  logPattern: (example: string, count: number) => string
  logVolumeBack: (product: string) => string
  npsDropped: (product: string, now: number, before: number) => string
  npsAnswers: (answers: number) => string
  npsBack: (product: string) => string
  emailProblems: (product: string, bounce: number, complaint: number) => string
  emailProblemsDetail: (
    emails: number,
    bounced: number,
    complained: number,
    tags: string[],
  ) => string
  emailBack: (product: string) => string
  dkimMissing: (product: string, domain: string, status: string) => string
  dkimDetail: (selector: string) => string
  dkimBack: (product: string, domain: string) => string
  accessMissing: (product: string) => string
  accessBouncing: (product: string, percent: number) => string
  accessDetail: (
    signups: number,
    reason: 'missing' | 'bouncing',
    delivered: number,
    usual: number,
    bounced: number,
    emails: number,
  ) => string
  accessBack: (product: string) => string
  activationDropped: (product: string, percent: number, usual: number) => string
  activationDetail: (event: string, signups: number, activated: number) => string
  activationBack: (product: string) => string
  churnInvoluntary: (product: string, lost: string) => string
  churnDetail: (churned: number, share: number, usual: string) => string
  churnBack: (product: string) => string
  loginsSpiked: (product: string, count: number) => string
  loginsCount: (event: string, expected: number) => string
  loginsBack: (product: string) => string
  quietTogether: (count: number) => string
  quietWhich: (names: string[], all: boolean) => string
  quietBack: () => string
  unseenPaid: (product: string, count: number) => string
  unseenShare: (count: number, total: number, usual: number) => string
  unseenBack: (product: string) => string
  checkoutErrors: (product: string, people: number) => string
  checkoutSales: (sales: number, expected: number, hours: number) => string
  checkoutBack: (product: string) => string
  unprofitable: (product: string, count: number) => string
  unprofitableTotals: (cost: string, revenue: string) => string
  unprofitableBack: (product: string) => string
  exportFailing: (name: string, backfill: boolean) => string
  exportError: (error: string) => string
  exportBack: (name: string) => string
  pageviewsDropped: (product: string, percent: number) => string
  pageviewsServer: (count: number, expected: number, server: 'spans' | 'logs') => string
  pageviewsBack: (product: string) => string
  pageviewsLasted: (duration: string) => string
  /** New security findings of one severity on a product, and when all of them were handled. */
  security: (product: string, severity: Severity, count: number) => string
  securityFixed: (product: string, severity: Severity) => string
  /** "and 3 more" after the first findings listed. */
  andMore: (count: number) => string
  /** A short name for each security check, for the list in the message. */
  checks: Record<string, string>
  /** A site meant to be found tells search engines to stay out, and when that ended. */
  seoBlocked: (product: string) => string
  seoBlockedBack: (product: string) => string
  /** A short name for each SEO check that hides a site, for the list in the message. */
  seoChecks: Record<string, string>
  organicDropped: (product: string, percent: number) => string
  organicCount: (week: number, usual: number) => string
  /** The SEO findings open during a fall of visits from search: they may be related. */
  organicMaybe: (list: string) => string
  organicBack: (product: string) => string
  downFor: (duration: string) => string
  /** "Seen from 2 of 3 places: this server, Frankfurt." */
  downFrom: (count: number, checked: number, places: string) => string
  sharedOutage: (products: string) => string
  thisServer: string
  wasDownFor: (duration: string) => string
  manyDown: (count: number) => string
  manyUp: (count: number) => string
  /** Providers the product uses that are down now (provider status monitors). */
  providersDown: (names: string[], products: number) => string
  many: (count: number) => string
  manyResolved: (count: number) => string
  /** An emergency someone opened by hand. */
  manual: (product: string, title: string) => string
  manualOver: (product: string, title: string) => string
  manualBy: (name: string) => string
  manualLasted: (duration: string) => string
  /** First line of a page: the person is told because of their turn or a policy. */
  paged: string
  /** A later step: nobody took it in that long. */
  pagedAgain: (waited: string) => string
  /** The runbook under an opening message; `cut` when it was shortened. */
  runbook: (text: string, cut: boolean) => string
  failure: Record<FailureKey, (values: Record<string, string>) => string>
  minutes: (n: number) => string
  hours: (h: number, m: number) => string
  days: (d: number, h: number) => string
  /** The buttons a chat draws under the message. */
  buttons: ChatButtonLabels
  /** The line a chat message gets once its emergency changed elsewhere. */
  chatTook: (names: string[]) => string
  chatClosedBy: (name: string) => string
  chatResolved: string
  /** Before the "I'm on it" link in an e-mail to one person. */
  takeByEmail: string
}

const words: Record<AlertLocale, Words> = {
  en: {
    down: (m) => `${m} is down`,
    up: (m) => `${m} is back up`,
    missed: (m) => `${m} did not check in`,
    provider: (m) => `${m} reports an outage`,
    cert: (m, d) =>
      d <= 0
        ? `The certificate of ${m} has expired`
        : `The certificate of ${m} expires in ${d} days`,
    certRenewed: (m) => `The certificate of ${m} was renewed`,
    slow: (m) => `${m} is slow`,
    slowDetail: (ms, line, n) =>
      `Answered in ${ms} ms, over its line of ${line} ms, ${n} checks in a row.`,
    fast: (m) => `${m} is fast again`,
    dnsChanged: (m) => `The DNS answer of ${m} changed`,
    dnsChangedDetail: (b, a) => `Was: ${b}. Now: ${a}.`,
    domain: (p, d, days) =>
      days <= 0
        ? `The domain ${d} of ${p} has expired`
        : `The domain ${d} of ${p} expires in ${days} days`,
    domainRenewed: (p, d) => `The domain ${d} of ${p} was renewed`,
    spike: (p, n, min) => `Error spike on ${p}: ${n} errors in ${min} min`,
    spikeNormal: (n) => `Normal for this time is about ${n}.`,
    spikeTop: (issue, n) => `Most: ${issue} (${n}).`,
    spikeOver: (p) => `Errors on ${p} are back to normal`,
    spikeLasted: (d) => `The spike lasted ${d}.`,
    newIssue: (p) => `New issue on ${p}`,
    newIssues: (n) => `${n} new issues`,
    newIssueWhere: (c) => `In ${c}.`,
    stopped: (p, e) => `${e} stopped on ${p}`,
    stoppedFor: (d, n) => `None for ${d}; normal for this time is about ${n} an hour.`,
    stoppedBack: (p, e) => `${e} is arriving again on ${p}`,
    stoppedLasted: (d) => `It was missing for ${d}.`,
    serviceSilent: (p, sv) => `${sv} went quiet on ${p}`,
    serviceSilentFor: (d, n) =>
      `No logs, traces or metrics for ${d}; at this time it normally sends in ${n} of every 60 minutes.`,
    serviceSilentLongest: (d, n) =>
      `No logs, traces or metrics for ${d}; at this time of day, its longest quiet in the last 7 days was ${n} min.`,
    serviceSilentFixed: (d, n) =>
      `No logs, traces or metrics for ${d}; it is set to tell after ${n} min without data.`,
    serviceBack: (p, sv) => `${sv} is sending again on ${p}`,
    serviceLasted: (d) => `It was quiet for ${d}.`,
    containerDown: (p, n) => `${n} stopped on ${p}`,
    containerDownStatus: (pl, state, st) =>
      `${pl} shows it ${
        {
          stopped: 'stopped',
          degraded: 'partly stopped',
          unhealthy: 'failing its health check',
          restarting: 'restarting',
          starting: 'starting',
        }[state] ?? 'not running'
      }${st ? ` (${st})` : ''}.`,
    containerBack: (p, n) => `${n} is running again on ${p}`,
    containerLasted: (d) => `It was down for ${d}.`,
    restarting: (p, n) => `${n} keeps restarting on ${p}`,
    restartingCount: (n, r) =>
      `${n} ${n === 1 ? 'restart' : 'restarts'} in 15 min${r ? ` (last: ${r})` : ''}.`,
    restartingGaveUp: (pl) => `${pl} gave up restarting it: it crashed too many times.`,
    diskFilling: (p, n) => `Disk ${n} is filling up on ${p}`,
    diskFillingDetail: (pc, h, d) =>
      `${pc}% used${h === null ? '' : `, full in about ${h < 48 ? `${h} h` : `${Math.round(h / 24)} days`} at this pace`}${d > 0 ? ` (+${d} points a day)` : ''}.`,
    diskBack: (p, n) => `Disk ${n} has room again on ${p}`,
    deployFailed: (p, n) => `Deploy of ${n} failed on ${p}`,
    deployFailedDetail: (c) => `${c ? `Commit ${c}. ` : ''}The version before keeps running.`,
    deployBack: (p, n) => `${n} deployed on ${p}`,
    deployErrors: (p, w) => `More errors after the deploy of ${w} on ${p}`,
    spikeAfterDeploy: (w, m) => `A deploy of ${w} went live ${m} min before; it may be related.`,
    deployErrorsDetail: (a, b, m, f) =>
      `${a} ${a === 1 ? 'error' : 'errors'} in the ${m} min after it, ${b} in the ${m} min before${f > 0 ? `; ${f} new ${f === 1 ? 'issue' : 'issues'}` : ''}. The deploy may have brought them.`,
    deployErrorsOver: (p, w) => `Errors back to normal after the deploy of ${w} on ${p}`,
    deploySignups: (p, w) => `Fewer sign-ups after the deploy of ${w} on ${p}`,
    deploySignupsDetail: (c, e, h) =>
      `${c} in the ${h} ${h === 1 ? 'hour' : 'hours'} after it; about ${e} in the same hours of the days before. The deploy may have broken sign-up.`,
    deploySignupsOver: (p, w) => `Sign-ups back to normal after the deploy of ${w} on ${p}`,
    deploySecurity: (p, w, n) =>
      `${n} new security ${n === 1 ? 'finding' : 'findings'} after the deploy of ${w} on ${p}`,
    deploySecurityOver: (p, w) => `The findings after the deploy of ${w} on ${p} are closed`,
    deploySecurityMay: 'The deploy may have exposed them.',
    trafficNoSignups: (p, h) =>
      `Visits but no sign-up on ${p} in ${h} ${h === 1 ? 'hour' : 'hours'}`,
    trafficNoSignupsDetail: (v, u, e) =>
      `${v} page views, about ${u} usual; about ${e} sign-ups were expected. Sign-up may be broken.`,
    trafficNoSignupsOver: (p) => `Sign-ups are coming in again on ${p}`,
    trafficNoCharges: (p, h) =>
      `Visits but no charge on ${p} in ${h} ${h === 1 ? 'hour' : 'hours'}`,
    trafficNoChargesDetail: (v, u, e) =>
      `${v} page views, about ${u} usual; about ${e} charges were expected. Checkout or the payment connection may be broken.`,
    trafficNoChargesOver: (p) => `Charges are coming in again on ${p}`,
    chargesLasted: (d) => `None came for ${d}.`,
    churnErrors: (p, h, c) => `${h} of ${c} customers who left ${p} this week were hit by errors`,
    churnErrorsDetail: (pc, u, i) =>
      `${pc}% of those who left, against ${u}% of paying customers. The errors may have made them leave${i ? `: ${i}` : ''}.`,
    churnErrorsOver: (p) => `Cancellations on ${p} no longer follow the errors`,
    aiRevenue: (p, r) => `AI cost on ${p} up ${r}% while revenue is not`,
    aiRevenueDetail: (a, u, rr, sh) =>
      `${a} of AI calls in 7 days, ${u} in a usual week; revenue ${rr >= 0 ? `up ${rr}%` : `down ${-rr}%`}${sh !== null ? `; AI is ${sh}% of it` : ''}. Margins may be shrinking.`,
    aiRevenueOver: (p) => `AI cost on ${p} is back in step with revenue`,
    logAlert: (p, s) => `Log alert on ${p}: ${s}`,
    logAlertLines: (n, m) => `${n} matching ${n === 1 ? 'line' : 'lines'} in the last ${m} min.`,
    logAlertOver: (p, s) => `${s} is quiet again on ${p}`,
    logAlertQuiet: (m) => `No matching line for ${m} min.`,
    eventAlert: (p, a) => `Event alert on ${p}: ${a}`,
    eventAlertValue: (w, v, m, c, t) =>
      `${w}: ${v} in the last ${m} min; the limit is ${c === 'at_least' ? 'at least' : 'fewer than'} ${t}.`,
    eventAlertSum: (prop, e) => `${prop} of ${e}, added up`,
    eventAlertOver: (p, a) => `${a} is back within its limit on ${p}`,
    eventAlertLasted: (d) => `It lasted ${d}.`,
    metricAlert: (p, a, g) => `Metric alert on ${p}: ${a}${g ? ` (${g})` : ''}`,
    metricAlertValue: (m, v, min, c, t) =>
      `${m}: ${v} over the last ${min} min; the limit is ${c === 'above' ? 'above' : 'below'} ${t}.`,
    metricAlertOver: (p, a, g) => `${a}${g ? ` (${g})` : ''} is back within its limit on ${p}`,
    paymentsFailing: (p, pct) => `Payments failing on ${p}: ${pct}% of charges`,
    paymentsFailed: (f, t, m) => `${f} of ${t} charges failed in the last ${m} min.`,
    paymentsBack: (p) => `Payments are going through again on ${p}`,
    paymentsLasted: (d) => `They failed for ${d}.`,
    runaway: (p, x) =>
      x > 0 ? `Cost runaway on ${p}: ${x}× its normal hour` : `Cost runaway on ${p}`,
    runawaySpent: (s, n) => `${s} spent in one hour; a normal hour is ${n}.`,
    runawayOver: (p) => `Spend is back to normal on ${p}`,
    runawayLasted: (d) => `It ran high for ${d}.`,
    freeTierNear: (p, n, pct) => `${n} on ${p}: ${pct}% of the free tier used`,
    freeTierOver: (p, n) => `${n} on ${p}: past the free tier, now charged`,
    freeTierUsed: (u, f, r) =>
      f ? `${u} of ${f} free this period; renews on ${r}.` : `Renews on ${r}.`,
    freeTierRenewed: (n) => `The free tier of ${n} renewed`,
    budgetNear: (p, f, b) => `${p} heads for ${f} this month, near its budget of ${b}`,
    budgetOver: (p, f, b) => `${p} heads for ${f} this month, over its budget of ${b}`,
    budgetSpent: (s, w) =>
      `${s} spent so far; the forecast adds the last 7 days' pace for the days left. Warns at ${w}% of the budget.`,
    budgetBack: (p) => `${p} is back within its budget`,
    signupsDropped: (p, x) => `Sign-ups dropped on ${p}: ${x}% under expected`,
    signupsCount: (c, e) => `${c} in the last 24 hours; about ${e} were expected.`,
    signupsBack: (p) => `Sign-ups are back to normal on ${p}`,
    signupsLasted: (d) => `They were low for ${d}.`,
    inactiveRose: (p, x) => `More people going inactive on ${p}: ${x}% over usual`,
    inactiveCount: (c, e, d) =>
      `${c} went ${d} days without using it in the last 7 days; about ${e} a week is usual.`,
    inactiveBack: (p) => `People going inactive are back to usual on ${p}`,
    logVolume: (p, n, min) => `Unusual log volume on ${p}: ${n} lines in ${min} min`,
    logVolumeNormal: (n) => `Normal for this time is about ${n}.`,
    logErrors: (p, x, min) => `More error lines than usual on ${p}: ${x}% of the last ${min} min`,
    logErrorsNormal: (n, x) => `${n} error lines; about ${x}% is usual at this time.`,
    logPattern: (e, n) => `Most of it: "${e}" (${n}×).`,
    logVolumeBack: (p) => `Logs are back to normal on ${p}`,
    npsDropped: (p, n, b) => `NPS dropped on ${p}: ${n}, from ${b} in the 30 days before`,
    npsAnswers: (a) => `${a} answers in the last 30 days.`,
    npsBack: (p) => `NPS is back on ${p}`,
    emailProblems: (p, b, c) =>
      b > 0 && c > 0
        ? `E-mails of ${p} bouncing and marked as spam: ${b}% and ${c}%`
        : c > 0
          ? `E-mails of ${p} marked as spam: ${c}%`
          : `E-mails of ${p} bouncing: ${b}% bounced for good`,
    emailProblemsDetail: (e, b, c, t) =>
      `${b} hard bounces and ${c} spam complaints out of ${e} e-mails in the last 24 hours.${t.length > 0 ? ` Most in: ${t.join(', ')}.` : ''} Providers suspend sending near 5% bounces or 0.1% complaints, and people may not get welcome or password e-mails.`,
    emailBack: (p) => `E-mails of ${p} are back under the bounce and complaint marks`,
    dkimMissing: (p, d, s) =>
      s === 'weak'
        ? `${p}: DKIM key of ${d} is too short`
        : `${p}: ${d} sends e-mail without a DKIM key`,
    dkimDetail: (s) =>
      `Nothing valid at the ${s}._domainkey record. Mailbox providers may put its e-mail in spam; publish the key your provider shows for the domain.`,
    dkimBack: (p, d) => `${p}: DKIM key of ${d} is published again`,
    accessMissing: (p) => `${p}: welcome and password e-mails stopped arriving`,
    accessBouncing: (p, x) => `${p}: ${x}% of welcome and password e-mails bounce`,
    accessDetail: (n, r, _d, u, b, e) =>
      `${n} people signed up in the last 24 hours, ${
        r === 'missing'
          ? `and no welcome, confirmation, password or invite e-mail was delivered (about ${u} a day is usual).`
          : `and ${b} of ${e} welcome, confirmation, password or invite e-mails hard-bounced.`
      } The e-mail may be keeping them from getting in.`,
    accessBack: (p) => `${p}: welcome and password e-mails are arriving again`,
    activationDropped: (p, x, u) =>
      `${p}: fewer people activate, ${x}% of last week's sign-ups against ${u}% usual`,
    activationDetail: (e, n, a) =>
      `${a} of ${n} people who signed up did ${e} within a day, while sign-ups held. Onboarding may be broken somewhere between the two.`,
    activationBack: (p) => `${p}: activation is back to usual`,
    churnInvoluntary: (p, l) => `${p}: ${l} a month lost after refused charges this week`,
    churnDetail: (c, x, u) =>
      `${c} ${c === 1 ? 'customer' : 'customers'} stopped paying in the last 7 days, ${x}% of the revenue lost after refused charges (about ${u} in a usual week). It may be involuntary churn: card retries or a reminder may win them back.`,
    churnBack: (p) => `${p}: churn after refused charges is back to usual`,
    loginsSpiked: (p, c) => `Spike of failed logins on ${p}: ${c} in the last hour`,
    loginsCount: (e, x) =>
      `Counted by the ${e} event; about ${x} an hour is usual. Someone may be trying passwords, or the login may be broken.`,
    loginsBack: (p) => `Failed logins are back to usual on ${p}`,
    quietTogether: (c) => `${c} products stopped sending events at the same time`,
    quietWhich: (n, all) =>
      `${n.join(', ')}. ${all ? 'Every product that sends steadily stopped: check the Octadash ingest and the network to it first.' : 'Look at what they share: the network to the ingest, a key rotated, an SDK update, a deploy of all of them.'}`,
    quietBack: () => 'Products are sending events again',
    unseenPaid: (p, c) =>
      `${c} new customers paid for ${p} and were not seen in it after; they may not have got in`,
    unseenShare: (c, t, u) =>
      `${c} of ${t} new customers in the last 7 days; usually ${u}% are not seen.`,
    unseenBack: (p) => `New customers of ${p} are seen in it again after paying`,
    checkoutErrors: (p, n) =>
      `Errors on the buying pages of ${p} hit ${n} people while sales fell; they may be stopping purchases`,
    checkoutSales: (s, e, h) => `${s} paid charges in the last ${h} h; about ${e} usual.`,
    checkoutBack: (p) => `The buying pages of ${p} are back to usual`,
    unprofitable: (p, c) =>
      c === 1
        ? `A paying customer of ${p} costs more than they pay`
        : `${c} paying customers of ${p} cost more than they pay`,
    unprofitableTotals: (c, r) => `Costs of ${c} in 30 days against ${r} a month.`,
    unprofitableBack: (p) => `Every paying customer of ${p} costs less than they pay again`,
    exportFailing: (n, b) =>
      b ? `Sending past data to ${n} is failing` : `Continuous export to ${n} is failing`,
    exportError: (e) =>
      `${e} Each run tries again from where it stopped, so nothing is lost; see Settings, Export data.`,
    exportBack: (n) => `Continuous export to ${n} is delivering again`,
    pageviewsDropped: (p, x) => `Page views dropped on ${p}: ${x}% under a usual day`,
    pageviewsServer: (c, e, s) =>
      `${c} in the last 24 hours, about ${e} expected, while the server ${s === 'spans' ? 'answered as many requests' : 'logged as much'} as usual. An ad blocker or a broken script, most likely.`,
    pageviewsBack: (p) => `Page views are back to normal on ${p}`,
    pageviewsLasted: (d) => `They were low for ${d}.`,
    security: (p, sev, c) => `${p}: ${c} new ${sev} security ${c === 1 ? 'problem' : 'problems'}`,
    securityFixed: (p, sev) => `${p}: the new ${sev} security problems were handled`,
    seoBlocked: (p) => `${p} tells search engines to stay out`,
    seoBlockedBack: (p) => `Search engines can read ${p} again`,
    seoChecks: {
      robots_error: 'robots.txt answers an error',
      robots_blocks_all: 'robots.txt shuts every page',
      noindex: 'the page says noindex',
      sitemap_noindex: 'pages of the sitemap say noindex',
    },
    organicDropped: (p, x) => `Visits from search fell on ${p}: ${x}% under a usual week`,
    organicCount: (w, u) => `${w} in the last 7 days, about ${u} in a usual week.`,
    organicMaybe: (l) => `Open in SEO, may be related: ${l}.`,
    organicBack: (p) => `Visits from search are back to usual on ${p}`,
    andMore: (c) => `and ${c} more`,
    checks: {
      hsts: 'HSTS missing',
      csp: 'no Content-Security-Policy',
      frame: 'can be framed',
      nosniff: 'no nosniff',
      referrer: 'no Referrer-Policy',
      cookie_secure: 'cookie without Secure',
      cookie_httponly: 'cookie readable by scripts',
      cookie_samesite: 'cookie without SameSite',
      spf: 'SPF missing or wrong',
      dmarc: 'DMARC missing or only reporting',
      tls_old: 'old TLS accepted',
      tls_cipher: 'weak TLS ciphers',
      tls_key: 'short certificate key',
      tls_self_signed: 'self-signed certificate',
      tls_chain: 'incomplete certificate chain',
      orphan_subdomain: 'orphan subdomain',
      subdomain_new: 'new subdomain',
      exposed_env: 'public .env file',
      exposed_git: 'public .git folder',
      exposed_sql: 'public database dump',
      exposed_status: 'public server status page',
      source_map: 'public source maps',
      open_port: 'database port open to the internet',
      vulnerable_dependency: 'vulnerable dependency',
    },
    downFor: (d) => `Down for ${d}.`,
    downFrom: (n, of, places) => `Seen from ${n} of ${of} places: ${places}.`,
    sharedOutage: (list) => `${list} also use it, so it may be the same incident there.`,
    thisServer: 'this server',
    wasDownFor: (d) => `It was down for ${d}.`,
    manyDown: (n) => `${n} monitors are down`,
    manyUp: (n) => `${n} monitors are back up`,
    providersDown: (names, products) => {
      const who = products > 1 ? 'these products use' : 'this product uses'
      return names.length === 1
        ? `${names[0]}, which ${who}, reports an outage now. It may be the cause.`
        : `Providers ${who} report an outage now: ${names.join(', ')}. They may be the cause.`
    },
    many: (n) => `${n} alerts`,
    manyResolved: (n) => `${n} alerts resolved`,
    manual: (p, t) => `${p}: ${t}`,
    manualOver: (p, t) => `${p}: ${t} (over)`,
    manualBy: (name) => `Opened by ${name}.`,
    manualLasted: (d) => `It lasted ${d}.`,
    paged: 'You are being called for this: take it in the panel ("I\'m on it") to stop the calls.',
    pagedAgain: (w) =>
      `Nobody took it in ${w}, so you are being called now. Take it in the panel ("I'm on it") to stop the calls.`,
    runbook: (text, cut) =>
      `What to do:\n${text}${cut ? '…\n(The whole runbook is on the emergency page.)' : ''}`,
    failure: {
      timeout: () => 'Did not answer in time',
      refused: () => 'Connection refused',
      notFound: () => 'Domain not found',
      reset: () => 'Connection dropped',
      tls: (v) => `HTTPS error (${v.code})`,
      notHealth: () => 'Answered with a page, not a /health answer',
      http: (v) => `Answered HTTP ${v.status}`,
      noPingYet: () => 'No ping yet',
      noPingFor: (v) => `No ping for ${v.minutes} min`,
      private: () => 'Points to a private address',
      tooManyRedirects: () => 'Too many redirects',
      keywordMissing: () => 'The expected text is missing from the answer',
      keywordFound: () => 'The answer has the text it must not have',
      afterMaintenance: () => 'Still down when the maintenance ended',
      noReply: () => 'No reply to the message sent',
      closed: () => 'Closed the connection without answering',
      unreachable: () => 'The server cannot be reached',
      noRecords: () => 'No record of this type',
      servfail: (v) => `The name server failed to answer (${v.code})`,
      answerMissing: () => 'No record has the expected value',
      pingUnavailable: () => 'Ping is not installed on the Octadash server',
      pingNotPermitted: () => 'The Octadash server is not allowed to ping',
      providerMajor: () => 'Its status page reports a partial outage',
      providerCritical: () => 'Its status page reports a major outage',
      providerPart: (v) => `Its status page reports an outage of ${v.part ?? ''}`,
      notStatusPage: () => 'Its status page could not be read',
      other: (v) => v.code ?? '',
    },
    minutes: (n) => `${n} min`,
    hours: (h, m) => (m ? `${h} h ${m} min` : `${h} h`),
    days: (d, h) => (h ? `${d} d ${h} h` : `${d} d`),
    buttons: { take: "I'm on it", resolve: 'Resolved', open: 'Open in Octadash' },
    chatTook: (names) =>
      `✋ ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are` : `${names[0]} is`} on it`,
    chatClosedBy: (name) => `✅ ${name} marked it resolved`,
    chatResolved: '✅ Resolved',
    takeByEmail: "I'm on it (stops calling the next people)",
  },
  'pt-BR': {
    down: (m) => `${m} está fora do ar`,
    up: (m) => `${m} voltou`,
    missed: (m) => `${m} não deu sinal`,
    provider: (m) => `${m} informa que está com falha`,
    cert: (m, d) =>
      d <= 0 ? `O certificado de ${m} venceu` : `O certificado de ${m} vence em ${d} dias`,
    certRenewed: (m) => `O certificado de ${m} foi renovado`,
    slow: (m) => `${m} está lento`,
    slowDetail: (ms, line, n) =>
      `Respondeu em ${ms} ms, acima do limite de ${line} ms, ${n} checagens seguidas.`,
    fast: (m) => `${m} voltou a responder rápido`,
    dnsChanged: (m) => `A resposta de DNS de ${m} mudou`,
    dnsChangedDetail: (b, a) => `Antes: ${b}. Agora: ${a}.`,
    domain: (p, d, days) =>
      days <= 0 ? `O domínio ${d} de ${p} venceu` : `O domínio ${d} de ${p} vence em ${days} dias`,
    domainRenewed: (p, d) => `O domínio ${d} de ${p} foi renovado`,
    spike: (p, n, min) => `Pico de erros em ${p}: ${n} erros em ${min} min`,
    spikeNormal: (n) => `O normal para este horário é cerca de ${n}.`,
    spikeTop: (issue, n) => `Mais frequente: ${issue} (${n}).`,
    spikeOver: (p) => `Os erros de ${p} voltaram ao normal`,
    spikeLasted: (d) => `O pico durou ${d}.`,
    newIssue: (p) => `Issue nova em ${p}`,
    newIssues: (n) => `${n} issues novas`,
    newIssueWhere: (c) => `Em ${c}.`,
    stopped: (p, e) => `${e} parou em ${p}`,
    stoppedFor: (d, n) => `Nenhum há ${d}; o normal para este horário é cerca de ${n} por hora.`,
    stoppedBack: (p, e) => `${e} voltou a chegar em ${p}`,
    stoppedLasted: (d) => `Ficou sem chegar por ${d}.`,
    serviceSilent: (p, sv) => `${sv} parou de enviar em ${p}`,
    serviceSilentFor: (d, n) =>
      `Nenhum log, trace ou métrica há ${d}; neste horário ele costuma enviar em ${n} de cada 60 minutos.`,
    serviceSilentLongest: (d, n) =>
      `Nenhum log, trace ou métrica há ${d}; neste horário, o maior silêncio dele nos últimos 7 dias foi de ${n} min.`,
    serviceSilentFixed: (d, n) =>
      `Nenhum log, trace ou métrica há ${d}; ele está ajustado para avisar depois de ${n} min sem dados.`,
    serviceBack: (p, sv) => `${sv} voltou a enviar em ${p}`,
    serviceLasted: (d) => `Ficou sem enviar por ${d}.`,
    containerDown: (p, n) => `${n} parou em ${p}`,
    containerDownStatus: (pl, state, st) =>
      `O ${pl} mostra que ele está ${
        {
          stopped: 'parado',
          degraded: 'com parte parada',
          unhealthy: 'falhando no health check',
          restarting: 'reiniciando',
          starting: 'iniciando',
        }[state] ?? 'fora do ar'
      }${st ? ` (${st})` : ''}.`,
    containerBack: (p, n) => `${n} voltou a rodar em ${p}`,
    containerLasted: (d) => `Ficou parado por ${d}.`,
    restarting: (p, n) => `${n} não para de reiniciar em ${p}`,
    restartingCount: (n, r) =>
      `${n} ${n === 1 ? 'reinício' : 'reinícios'} em 15 min${r ? ` (último: ${r})` : ''}.`,
    restartingGaveUp: (pl) => `O ${pl} desistiu de reiniciar: caiu vezes demais.`,
    diskFilling: (p, n) => `Disco ${n} enchendo em ${p}`,
    diskFillingDetail: (pc, h, d) =>
      `${String(pc).replace('.', ',')}% usado${h === null ? '' : `, cheio em cerca de ${h < 48 ? `${h} h` : `${Math.round(h / 24)} dias`} neste ritmo`}${d > 0 ? ` (+${String(d).replace('.', ',')} pontos por dia)` : ''}.`,
    diskBack: (p, n) => `Disco ${n} com espaço de novo em ${p}`,
    deployFailed: (p, n) => `Deploy de ${n} falhou em ${p}`,
    deployFailedDetail: (c) => `${c ? `Commit ${c}. ` : ''}A versão anterior continua rodando.`,
    deployBack: (p, n) => `${n} publicado em ${p}`,
    deployErrors: (p, w) => `Mais erros depois do deploy de ${w} em ${p}`,
    spikeAfterDeploy: (w, m) => `Um deploy de ${w} entrou no ar ${m} min antes; pode ter relação.`,
    deployErrorsDetail: (a, b, m, f) =>
      `${a} ${a === 1 ? 'erro' : 'erros'} nos ${m} min depois, ${b} nos ${m} min antes${f > 0 ? `; ${f} ${f === 1 ? 'erro novo' : 'erros novos'}` : ''}. O deploy pode ter trazido.`,
    deployErrorsOver: (p, w) => `Erros voltaram ao normal depois do deploy de ${w} em ${p}`,
    deploySignups: (p, w) => `Menos cadastros depois do deploy de ${w} em ${p}`,
    deploySignupsDetail: (c, e, h) =>
      `${c} ${h === 1 ? 'na hora' : `nas ${h} horas`} depois; cerca de ${e} nas mesmas horas dos dias anteriores. O deploy pode ter quebrado o cadastro.`,
    deploySignupsOver: (p, w) => `Cadastros voltaram ao normal depois do deploy de ${w} em ${p}`,
    deploySecurity: (p, w, n) =>
      `${n} ${n === 1 ? 'achado novo' : 'achados novos'} de segurança depois do deploy de ${w} em ${p}`,
    deploySecurityOver: (p, w) => `Os achados depois do deploy de ${w} em ${p} foram fechados`,
    deploySecurityMay: 'O deploy pode ter exposto.',
    trafficNoSignups: (p, h) =>
      `Visitas sem nenhum cadastro em ${p} ${h === 1 ? 'na última hora' : `nas últimas ${h} horas`}`,
    trafficNoSignupsDetail: (v, u, e) =>
      `${v} visualizações, o normal é cerca de ${u}; eram esperados cerca de ${e} cadastros. O cadastro pode estar quebrado.`,
    trafficNoSignupsOver: (p) => `Os cadastros voltaram a chegar em ${p}`,
    trafficNoCharges: (p, h) =>
      `Visitas sem nenhuma cobrança em ${p} ${h === 1 ? 'na última hora' : `nas últimas ${h} horas`}`,
    trafficNoChargesDetail: (v, u, e) =>
      `${v} visualizações, o normal é cerca de ${u}; eram esperadas cerca de ${e} cobranças. O checkout ou a conexão de pagamento pode estar quebrado.`,
    trafficNoChargesOver: (p) => `As cobranças voltaram a chegar em ${p}`,
    chargesLasted: (d) => `Nenhuma chegou por ${d}.`,
    churnErrors: (p, h, c) => `${h} de ${c} clientes que saíram de ${p} esta semana tiveram erros`,
    churnErrorsDetail: (pc, u, i) =>
      `${pc}% de quem saiu, contra ${u}% dos clientes pagantes. Os erros podem ter feito eles saírem${i ? `: ${i}` : ''}.`,
    churnErrorsOver: (p) => `Os cancelamentos em ${p} não acompanham mais os erros`,
    aiRevenue: (p, r) => `Custo de IA em ${p} subiu ${r}% e a receita não`,
    aiRevenueDetail: (a, u, rr, sh) =>
      `${a} em chamadas de IA em 7 dias, ${u} em uma semana normal; receita ${rr >= 0 ? `subiu ${rr}%` : `caiu ${-rr}%`}${sh !== null ? `; a IA é ${sh}% dela` : ''}. A margem pode estar encolhendo.`,
    aiRevenueOver: (p) => `O custo de IA em ${p} voltou a acompanhar a receita`,
    logAlert: (p, s) => `Alerta de log em ${p}: ${s}`,
    logAlertLines: (n, m) =>
      `${n} ${n === 1 ? 'linha encontrada' : 'linhas encontradas'} nos últimos ${m} min.`,
    logAlertOver: (p, s) => `${s} voltou ao silêncio em ${p}`,
    logAlertQuiet: (m) => `Nenhuma linha encontrada há ${m} min.`,
    eventAlert: (p, a) => `Alerta de evento em ${p}: ${a}`,
    eventAlertValue: (w, v, m, c, t) =>
      `${w}: ${v} nos últimos ${m} min; o limite é ${c === 'at_least' ? 'pelo menos' : 'menos de'} ${t}.`,
    eventAlertSum: (prop, e) => `soma de ${prop} em ${e}`,
    eventAlertOver: (p, a) => `${a} voltou ao limite em ${p}`,
    eventAlertLasted: (d) => `Durou ${d}.`,
    metricAlert: (p, a, g) => `Alerta de métrica em ${p}: ${a}${g ? ` (${g})` : ''}`,
    metricAlertValue: (m, v, min, c, t) =>
      `${m}: ${v} nos últimos ${min} min; o limite é ${c === 'above' ? 'acima de' : 'abaixo de'} ${t}.`,
    metricAlertOver: (p, a, g) => `${a}${g ? ` (${g})` : ''} voltou ao limite em ${p}`,
    paymentsFailing: (p, pct) => `Pagamentos falhando em ${p}: ${pct}% das cobranças`,
    paymentsFailed: (f, t, m) => `${f} de ${t} cobranças falharam nos últimos ${m} min.`,
    paymentsBack: (p) => `Os pagamentos voltaram a passar em ${p}`,
    paymentsLasted: (d) => `Falharam por ${d}.`,
    runaway: (p, x) =>
      x > 0 ? `Custo disparado em ${p}: ${x}× uma hora normal` : `Custo disparado em ${p}`,
    runawaySpent: (s, n) => `${s} gastos em uma hora; uma hora normal é ${n}.`,
    runawayOver: (p) => `O gasto voltou ao normal em ${p}`,
    runawayLasted: (d) => `Ficou alto por ${d}.`,
    freeTierNear: (p, n, pct) => `${n} em ${p}: ${pct}% da franquia grátis usada`,
    freeTierOver: (p, n) => `${n} em ${p}: passou da franquia grátis, agora é cobrado`,
    freeTierUsed: (u, f, r) =>
      f ? `${u} de ${f} grátis neste período; renova em ${r}.` : `Renova em ${r}.`,
    freeTierRenewed: (n) => `A franquia grátis de ${n} renovou`,
    budgetNear: (p, f, b) => `${p} deve fechar o mês em ${f}, perto do orçamento de ${b}`,
    budgetOver: (p, f, b) => `${p} deve fechar o mês em ${f}, acima do orçamento de ${b}`,
    budgetSpent: (s, w) =>
      `${s} gastos até agora; a previsão soma o ritmo dos últimos 7 dias nos dias que faltam. Avisa em ${w}% do orçamento.`,
    budgetBack: (p) => `${p} voltou para dentro do orçamento`,
    signupsDropped: (p, x) => `Cadastros caíram em ${p}: ${x}% abaixo do esperado`,
    signupsCount: (c, e) => `${c} nas últimas 24 horas; eram esperados cerca de ${e}.`,
    signupsBack: (p) => `Os cadastros voltaram ao normal em ${p}`,
    signupsLasted: (d) => `Ficaram baixos por ${d}.`,
    inactiveRose: (p, x) => `Mais pessoas ficando inativas em ${p}: ${x}% acima do normal`,
    inactiveCount: (c, e, d) =>
      `${c} ficaram ${d} dias sem usar nos últimos 7 dias; o normal é cerca de ${e} por semana.`,
    inactiveBack: (p) => `As pessoas ficando inativas voltaram ao normal em ${p}`,
    logVolume: (p, n, min) => `Volume de logs fora do normal em ${p}: ${n} linhas em ${min} min`,
    logVolumeNormal: (n) => `O normal para este horário é cerca de ${n}.`,
    logErrors: (p, x, min) =>
      `Mais linhas de erro que o normal em ${p}: ${x}% dos últimos ${min} min`,
    logErrorsNormal: (n, x) => `${n} linhas de erro; o normal neste horário é cerca de ${x}%.`,
    logPattern: (e, n) => `A maior parte: "${e}" (${n}×).`,
    logVolumeBack: (p) => `Os logs voltaram ao normal em ${p}`,
    npsDropped: (p, n, b) => `O NPS caiu em ${p}: ${n}, eram ${b} nos 30 dias antes`,
    npsAnswers: (a) => `${a} respostas nos últimos 30 dias.`,
    npsBack: (p) => `O NPS voltou em ${p}`,
    emailProblems: (p, b, c) =>
      b > 0 && c > 0
        ? `E-mails de ${p} voltando e marcados como spam: ${b}% e ${c}%`
        : c > 0
          ? `E-mails de ${p} marcados como spam: ${c}%`
          : `E-mails de ${p} voltando: ${b}% recusados de vez`,
    emailProblemsDetail: (e, b, c, t) =>
      `${b} recusas definitivas e ${c} reclamações de spam em ${e} e-mails nas últimas 24 horas.${t.length > 0 ? ` A maior parte em: ${t.join(', ')}.` : ''} Os provedores suspendem o envio perto de 5% de recusas ou 0,1% de reclamações, e as pessoas podem não receber e-mails de boas-vindas ou de senha.`,
    emailBack: (p) => `Os e-mails de ${p} voltaram para baixo dos limites de recusa e reclamação`,
    dkimMissing: (p, d, s) =>
      s === 'weak'
        ? `${p}: chave DKIM de ${d} curta demais`
        : `${p}: ${d} envia e-mail sem chave DKIM`,
    dkimDetail: (s) =>
      `Nada válido no registro ${s}._domainkey. Os provedores de e-mail podem mandar as mensagens para o spam; publique a chave que o seu provedor mostra para o domínio.`,
    dkimBack: (p, d) => `${p}: a chave DKIM de ${d} voltou a ser publicada`,
    accessMissing: (p) => `${p}: e-mails de boas-vindas e de senha pararam de chegar`,
    accessBouncing: (p, x) => `${p}: ${x}% dos e-mails de boas-vindas e de senha voltam`,
    accessDetail: (n, r, _d, u, b, e) =>
      `${n} pessoas se cadastraram nas últimas 24 horas, ${
        r === 'missing'
          ? `e nenhum e-mail de boas-vindas, confirmação, senha ou convite foi entregue (o normal é cerca de ${u} por dia).`
          : `e ${b} de ${e} e-mails de boas-vindas, confirmação, senha ou convite tiveram recusa definitiva.`
      } O e-mail pode estar impedindo que elas entrem.`,
    accessBack: (p) => `${p}: os e-mails de boas-vindas e de senha voltaram a chegar`,
    activationDropped: (p, x, u) =>
      `${p}: menos pessoas ativando, ${x}% dos cadastros da semana passada contra ${u}% no normal`,
    activationDetail: (e, n, a) =>
      `${a} de ${n} pessoas que se cadastraram fizeram ${e} em até um dia, com os cadastros estáveis. O começo de uso pode estar quebrado em algum ponto entre os dois.`,
    activationBack: (p) => `${p}: a ativação voltou ao normal`,
    churnInvoluntary: (p, l) =>
      `${p}: ${l} por mês perdidos depois de cobranças recusadas nesta semana`,
    churnDetail: (c, x, u) =>
      `${c} ${c === 1 ? 'cliente parou' : 'clientes pararam'} de pagar nos últimos 7 dias, ${x}% da receita perdida depois de cobranças recusadas (cerca de ${u} em uma semana normal). Pode ser cancelamento involuntário: novas tentativas no cartão ou um lembrete podem trazer de volta.`,
    churnBack: (p) => `${p}: os cancelamentos depois de cobrança recusada voltaram ao normal`,
    loginsSpiked: (p, c) => `Pico de login falho em ${p}: ${c} na última hora`,
    loginsCount: (e, x) =>
      `Contado pelo evento ${e}; o normal é cerca de ${x} por hora. Pode ser alguém tentando senhas, ou o login quebrado.`,
    loginsBack: (p) => `Os logins falhos voltaram ao normal em ${p}`,
    quietTogether: (c) => `${c} produtos pararam de mandar eventos ao mesmo tempo`,
    quietWhich: (n, all) =>
      `${n.join(', ')}. ${all ? 'Todos os produtos que mandam sempre pararam: confira primeiro o ingest do Octadash e a rede até ele.' : 'Veja o que eles têm em comum: a rede até o ingest, uma chave trocada, uma atualização de SDK, um deploy de todos.'}`,
    quietBack: () => 'Os produtos voltaram a mandar eventos',
    unseenPaid: (p, c) =>
      `${c} clientes novos pagaram ${p} e não apareceram no produto depois; pode ser que não tenham conseguido entrar`,
    unseenShare: (c, t, u) =>
      `${c} de ${t} clientes novos nos últimos 7 dias; o normal é ${u}% não aparecerem.`,
    unseenBack: (p) => `Os clientes novos de ${p} voltaram a aparecer depois de pagar`,
    checkoutErrors: (p, n) =>
      `Erros nas páginas de compra de ${p} atingiram ${n} pessoas enquanto as vendas caíram; podem estar impedindo compras`,
    checkoutSales: (s, e, h) =>
      `${s} cobranças pagas nas últimas ${h} h; o normal é cerca de ${e}.`,
    checkoutBack: (p) => `As páginas de compra de ${p} voltaram ao normal`,
    unprofitable: (p, c) =>
      c === 1
        ? `Um cliente pagante de ${p} custa mais do que paga`
        : `${c} clientes pagantes de ${p} custam mais do que pagam`,
    unprofitableTotals: (c, r) => `Custos de ${c} em 30 dias contra ${r} por mês.`,
    unprofitableBack: (p) => `Todo cliente pagante de ${p} voltou a custar menos do que paga`,
    exportFailing: (n, b) =>
      b
        ? `O envio dos dados antigos para ${n} está falhando`
        : `A exportação contínua para ${n} está falhando`,
    exportError: (e) =>
      `${e} Cada rodada tenta de novo de onde parou, então nada se perde; veja Configurações, Exportar dados.`,
    exportBack: (n) => `A exportação contínua para ${n} voltou a entregar`,
    pageviewsDropped: (p, x) => `Visualizações caíram em ${p}: ${x}% abaixo de um dia normal`,
    pageviewsServer: (c, e, s) =>
      `${c} nas últimas 24 horas, cerca de ${e} esperadas, enquanto o servidor ${s === 'spans' ? 'atendeu as requisições de sempre' : 'registrou os logs de sempre'}. Provavelmente um bloqueador de anúncio ou o script quebrado.`,
    pageviewsBack: (p) => `As visualizações voltaram ao normal em ${p}`,
    pageviewsLasted: (d) => `Ficaram baixas por ${d}.`,
    security: (p, sev, c) =>
      `${p}: ${c} ${c === 1 ? 'problema novo' : 'problemas novos'} de segurança ${SEVERITY_PT[sev][c === 1 ? 0 : 1]}`,
    securityFixed: (p, sev) =>
      `${p}: os problemas novos de segurança ${SEVERITY_PT[sev][1]} foram resolvidos ou aceitos`,
    seoBlocked: (p) => `${p} diz aos buscadores para não entrar`,
    seoBlockedBack: (p) => `Os buscadores podem ler ${p} de novo`,
    seoChecks: {
      robots_error: 'robots.txt responde erro',
      robots_blocks_all: 'robots.txt fecha todas as páginas',
      noindex: 'a página diz noindex',
      sitemap_noindex: 'páginas do sitemap dizem noindex',
    },
    organicDropped: (p, x) => `Visitas da busca caíram em ${p}: ${x}% abaixo de uma semana normal`,
    organicCount: (w, u) => `${w} nos últimos 7 dias, cerca de ${u} em uma semana normal.`,
    organicMaybe: (l) => `Aberto em SEO, pode ter relação: ${l}.`,
    organicBack: (p) => `As visitas da busca voltaram ao normal em ${p}`,
    andMore: (c) => `e mais ${c}`,
    checks: {
      hsts: 'sem HSTS',
      csp: 'sem Content-Security-Policy',
      frame: 'pode ser emoldurado',
      nosniff: 'sem nosniff',
      referrer: 'sem Referrer-Policy',
      cookie_secure: 'cookie sem Secure',
      cookie_httponly: 'cookie lido por scripts',
      cookie_samesite: 'cookie sem SameSite',
      spf: 'SPF ausente ou errado',
      dmarc: 'DMARC ausente ou só relatório',
      tls_old: 'TLS antigo aceito',
      tls_cipher: 'cifras TLS fracas',
      tls_key: 'chave do certificado curta',
      tls_self_signed: 'certificado autoassinado',
      tls_chain: 'cadeia do certificado incompleta',
      orphan_subdomain: 'subdomínio órfão',
      subdomain_new: 'subdomínio novo',
      exposed_env: 'arquivo .env público',
      exposed_git: 'pasta .git pública',
      exposed_sql: 'cópia do banco pública',
      exposed_status: 'página de status do servidor pública',
      source_map: 'mapas de código públicos',
      open_port: 'porta de banco aberta para a internet',
      vulnerable_dependency: 'dependência vulnerável',
    },
    downFor: (d) => `Fora do ar há ${d}.`,
    downFrom: (n, of, places) => `Visto de ${n} de ${of} locais: ${places}.`,
    sharedOutage: (list) => `${list} também usam, então pode ser o mesmo incidente lá.`,
    thisServer: 'este servidor',
    wasDownFor: (d) => `Ficou fora do ar por ${d}.`,
    manyDown: (n) => `${n} monitores fora do ar`,
    manyUp: (n) => `${n} monitores voltaram`,
    providersDown: (names, products) => {
      const who = products > 1 ? 'estes produtos usam' : 'este produto usa'
      return names.length === 1
        ? `${names[0]}, que ${who}, informa uma falha agora. Pode ser a causa.`
        : `Fornecedores que ${who} informam falha agora: ${names.join(', ')}. Podem ser a causa.`
    },
    many: (n) => `${n} alertas`,
    manyResolved: (n) => `${n} alertas resolvidos`,
    manual: (p, t) => `${p}: ${t}`,
    manualOver: (p, t) => `${p}: ${t} (encerrado)`,
    manualBy: (name) => `Aberto por ${name}.`,
    manualLasted: (d) => `Durou ${d}.`,
    paged:
      'Você está sendo chamado para isto: assuma no painel ("Estou cuidando") para parar as chamadas.',
    pagedAgain: (w) =>
      `Ninguém assumiu em ${w}, então você está sendo chamado agora. Assuma no painel ("Estou cuidando") para parar as chamadas.`,
    runbook: (text, cut) =>
      `O que fazer:\n${text}${cut ? '…\n(O roteiro completo está na página da emergência.)' : ''}`,
    failure: {
      timeout: () => 'Não respondeu a tempo',
      refused: () => 'Conexão recusada',
      notFound: () => 'Domínio não encontrado',
      reset: () => 'Conexão interrompida',
      tls: (v) => `Erro de HTTPS (${v.code})`,
      notHealth: () => 'Respondeu com uma página, não com uma resposta de /health',
      http: (v) => `Respondeu HTTP ${v.status}`,
      noPingYet: () => 'Nenhum ping ainda',
      noPingFor: (v) => `Sem ping há ${v.minutes} min`,
      private: () => 'Aponta para um endereço privado',
      tooManyRedirects: () => 'Redirecionamentos demais',
      keywordMissing: () => 'O texto esperado não está na resposta',
      keywordFound: () => 'A resposta tem o texto que não podia ter',
      afterMaintenance: () => 'Continuava fora do ar quando a manutenção acabou',
      noReply: () => 'Não respondeu à mensagem enviada',
      closed: () => 'Fechou a conexão sem responder',
      unreachable: () => 'O servidor não pode ser alcançado',
      noRecords: () => 'Nenhum registro desse tipo',
      servfail: (v) => `O servidor de nomes falhou ao responder (${v.code})`,
      answerMissing: () => 'Nenhum registro tem o valor esperado',
      pingUnavailable: () => 'O ping não está instalado no servidor do Octadash',
      pingNotPermitted: () => 'O servidor do Octadash não tem permissão para pingar',
      providerMajor: () => 'A página de status informa falha parcial',
      providerCritical: () => 'A página de status informa falha geral',
      providerPart: (v) => `A página de status informa falha em ${v.part ?? ''}`,
      notStatusPage: () => 'Não deu para ler a página de status',
      other: (v) => v.code ?? '',
    },
    minutes: (n) => `${n} min`,
    hours: (h, m) => (m ? `${h} h ${m} min` : `${h} h`),
    days: (d, h) => (h ? `${d} d ${h} h` : `${d} d`),
    buttons: { take: 'Estou cuidando', resolve: 'Resolvido', open: 'Abrir no Octadash' },
    chatTook: (names) =>
      `✋ ${names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names.at(-1)} estão` : `${names[0]} está`} cuidando`,
    chatClosedBy: (name) => `✅ ${name} marcou como resolvido`,
    chatResolved: '✅ Resolvido',
    takeByEmail: 'Estou cuidando (para de chamar as próximas pessoas)',
  },
}

export function duration(ms: number, locale: AlertLocale): string {
  const w = words[locale]
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return w.minutes(minutes)
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return w.hours(hours, minutes % 60)
  return w.days(Math.floor(hours / 24), hours % 24)
}

interface IncidentData {
  name?: string
  /** DNS answer changed: the records before and after, sorted. */
  dnsBefore?: string[]
  dnsAfter?: string[]
  /** E-mail: sent in the window, hard bounces, complaints, their percents and the kinds of e-mail most hit. */
  emails?: number
  bounced?: number
  complained?: number
  bouncePercent?: number
  complaintPercent?: number
  tags?: string[]
  /** E-mail and onboarding: sign-ups, those e-mails delivered and how many a day is usual. */
  signups?: number
  /** Activation: sign-ups of the last week that activated within a day. */
  activated?: number
  /** Involuntary churn: monthly revenue lost after refused charges and customers (currency and share below). */
  lost?: number
  churned?: number
  delivered?: number
  /** E-mail: the usual; paid and not seen: the usual percent not seen in the 4 weeks before. */
  usual?: number
  /** DKIM: the selector looked up and what was found. */
  selector?: string
  detail?: string
  /** Opened by hand: what the person wrote and their name. */
  description?: string
  by?: string
  /** Security: the severity of its rule and the findings it names. */
  severity?: Severity
  findings?: { check: string; asset: string }[]
  url?: string | null
  reason?: string | null
  days?: number
  /**
   * Log volume: why (`volume` or `errors`), the error lines, their share and
   * the usual share (percent; `share` below), and the patterns behind it.
   */
  errors?: number
  normalShare?: number
  patterns?: { id: string; count: number; example: string }[]
  /** Error spike: events in the window, the normal and the top issues. */
  count?: number
  normal?: number
  minutes?: number
  issues?: { id?: string; type?: string; value?: string; count?: number }[]
  /** Key event stopped: the event, when it last came and its normal per hour. */
  event?: string
  last?: string
  /**
   * Service went quiet: its `service.name`, `last` as above, and either the
   * longest quiet it had at this time (`longest`, minutes) or `fixed` with its
   * `minutes`. Emergencies opened before 7 Dec 2026 carry `normal` (minutes
   * with data per hour) instead.
   */
  service?: string
  longest?: number
  fixed?: boolean
  /** Containers: what the platform said, why it restarted, the deploy's commit. */
  status?: string
  platform?: string
  gaveUp?: boolean
  /** Disk filling: hours left at its pace (null: not growing) and points a day. */
  hoursLeft?: number | null
  perDay?: number
  why?: string | null
  commit?: string
  /** Deploy brought errors: the deploy's version, errors before and after it, issues first seen after. */
  version?: string
  before?: number
  after?: number
  newIssues?: number
  /** Error spike: the production deploy that went live in the hour before it, when there was one. */
  deploy?: { name?: string; version?: string; commit?: string; live: string }
  /** Log alert: the saved search's name and the minutes its count covers. */
  search?: string
  window?: number
  /** Event and metric alerts: the alert, what it measures and the value that crossed its limit. */
  alert?: string
  measureProperty?: string | null
  comparison?: 'at_least' | 'fewer_than' | 'above' | 'below'
  metric?: string
  group?: string
  threshold?: number
  /** Monitor slow: the answer that opened it and how many in a row were over the line. */
  ms?: number
  checks?: number
  /** Payments failing: charges in the window and how many failed. */
  failed?: number
  total?: number
  percent?: number
  /** Cost runaway: cents spent in the hour, its multiple of normal, and the hour. */
  spent?: number
  times?: number
  hour?: string
  /** Free tier: near its warn percent or over, units used and free, and the day it renews. */
  stage?: 'near' | 'over'
  used?: number
  free?: number | null
  renews?: string
  /**
   * Budget: this month's forecast and the budget, in minor units of
   * `currency`, the warn percent and the month ("2026-12"); `spent` is what
   * the month spent so far, in the same units.
   */
  forecast?: number
  budget?: number
  warn?: number
  month?: string
  /** Sign-ups dropped: sign-ups expected in the 24 hours (`count` has the real ones). */
  expected?: number
  /**
   * Deploy and fewer sign-ups, visits but no sign-ups: the hours judged; the
   * page views in them and the usual for those hours.
   */
  hours?: number
  views?: number
  usualViews?: number
  /**
   * Customers who cost more than they pay: their total cost, in minor units
   * of `currency` like `revenue`.
   */
  cost?: number
  /** Page views dropped: which server signal they were compared with. */
  server?: 'spans' | 'logs'
  /**
   * Cancellations after errors: the customers who left that the errors hit
   * (`count` has all who left), their share and the share of paying
   * customers hit; `issues` has those that hit the most of them.
   */
  hit?: number
  usualPercent?: number
  /**
   * AI cost growing faster than revenue: the week's AI cost and its usual, in
   * US dollars; revenue in minor units of `currency`; AI's share of it.
   */
  aiWeek?: number
  aiUsual?: number
  revenueRise?: number
  revenue?: number
  revenueUsual?: number
  currency?: string
  share?: number | null
  /** Monitor down, checked from more than one place: the places that saw it down, and how many checked. */
  places?: { down: string[]; checked: number }
  /** Provider outage: the other products that use the provider. */
  usedBy?: string[]
  /** Products stopped together: the products, and whether they are every steady one. */
  products?: { id: string; name: string; last: string }[]
  all?: boolean
  /** New issue: the issue and its first event's type, message and place. */
  issueId?: string
  type?: string
  value?: string
  culprit?: string
  /** What to do, copied from the monitor or the rule when it opened. */
  runbook?: string | null
  /** Export failing: the destination's error, and whether it is its backfill of past data. */
  error?: string
  backfill?: boolean
}

/** Chat apps cap a message near 4,000 characters; the rest is on the page. */
const RUNBOOK_IN_MESSAGE = 1200

export type AlertEvent = 'open' | 'resolve'

/** One incident as one line: the title, and what happened. */
export function describe(
  incident: PendingIncident,
  event: AlertEvent,
  now: Date,
  locale: AlertLocale,
) {
  const w = words[locale]
  const data = (incident.data ?? {}) as IncidentData
  const name = data.name ?? incident.project_name
  const started = new Date(incident.started_at).getTime()
  const ended = incident.resolved_at ? new Date(incident.resolved_at).getTime() : now.getTime()
  const reason = data.reason ? failureText(data.reason, locale) : null

  if (incident.kind === 'manual') {
    const title = data.name ?? ''
    return {
      title:
        event === 'open'
          ? w.manual(incident.project_name, title)
          : w.manualOver(incident.project_name, title),
      detail:
        event === 'open'
          ? [data.description ?? '', data.by ? w.manualBy(data.by) : ''].filter(Boolean).join(' ')
          : w.manualLasted(duration(ended - started, locale)),
    }
  }
  if (incident.kind === 'new_issue') {
    const text = [data.type, data.value].filter(Boolean).join(': ').slice(0, 160)
    return {
      title: w.newIssue(incident.project_name),
      detail: [text, data.culprit ? w.newIssueWhere(data.culprit) : ''].filter(Boolean).join(' '),
    }
  }
  if (incident.kind === 'error_spike') {
    if (event === 'resolve') {
      return {
        title: w.spikeOver(incident.project_name),
        detail: w.spikeLasted(duration(ended - started, locale)),
      }
    }
    const top = data.issues?.[0]
    const issue = top ? [top.type, top.value].filter(Boolean).join(': ').slice(0, 120) : ''
    return {
      title: w.spike(incident.project_name, data.count ?? 0, data.minutes ?? 15),
      detail: [
        w.spikeNormal(Math.round(data.normal ?? 0)),
        issue ? w.spikeTop(issue, top?.count ?? 0) : '',
        data.deploy
          ? w.spikeAfterDeploy(
              [data.deploy.name, data.deploy.version || (data.deploy.commit ?? '').slice(0, 7)]
                .filter(Boolean)
                .join(' '),
              Math.max(0, Math.round((started - new Date(data.deploy.live).getTime()) / 60_000)),
            )
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    }
  }
  if (incident.kind === 'key_event_stopped') {
    const key = data.event ?? ''
    const last = data.last ? new Date(data.last).getTime() : started
    if (event === 'resolve') {
      return {
        title: w.stoppedBack(incident.project_name, key),
        detail: w.stoppedLasted(duration(ended - last, locale)),
      }
    }
    const normal = data.normal ?? 0
    return {
      title: w.stopped(incident.project_name, key),
      detail: w.stoppedFor(
        duration(now.getTime() - last, locale),
        normal >= 10 ? Math.round(normal) : Math.round(normal * 10) / 10,
      ),
    }
  }
  if (incident.kind === 'service_silent') {
    const service = data.service ?? ''
    const last = data.last ? new Date(data.last).getTime() : started
    if (event === 'resolve') {
      return {
        title: w.serviceBack(incident.project_name, service),
        detail: w.serviceLasted(duration(ended - last, locale)),
      }
    }
    return {
      title: w.serviceSilent(incident.project_name, service),
      detail:
        data.fixed === true
          ? w.serviceSilentFixed(duration(now.getTime() - last, locale), data.minutes ?? 0)
          : typeof data.longest === 'number'
            ? w.serviceSilentLongest(duration(now.getTime() - last, locale), data.longest)
            : w.serviceSilentFor(
                duration(now.getTime() - last, locale),
                Math.max(1, Math.round(data.normal ?? 0)),
              ),
    }
  }
  if (incident.kind === 'log_alert') {
    const search = data.search ?? ''
    return event === 'resolve'
      ? {
          title: w.logAlertOver(incident.project_name, search),
          detail: w.logAlertQuiet(data.minutes ?? 15),
        }
      : {
          title: w.logAlert(incident.project_name, search),
          detail: w.logAlertLines(data.count ?? 1, data.window ?? 60),
        }
  }
  if (incident.kind === 'event_alert') {
    const alert = data.alert ?? ''
    if (event === 'resolve') {
      return {
        title: w.eventAlertOver(incident.project_name, alert),
        detail: w.eventAlertLasted(duration(ended - started, locale)),
      }
    }
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 })
    const what = data.measureProperty
      ? w.eventAlertSum(data.measureProperty, data.event ?? '')
      : (data.event ?? '')
    return {
      title: w.eventAlert(incident.project_name, alert),
      detail: w.eventAlertValue(
        what,
        number.format(Number(data.value ?? 0)),
        data.minutes ?? 60,
        data.comparison === 'fewer_than' ? 'fewer_than' : 'at_least',
        number.format(data.threshold ?? 0),
      ),
    }
  }
  if (incident.kind === 'metric_alert') {
    const alert = data.alert ?? ''
    const group = data.group ?? ''
    if (event === 'resolve') {
      return {
        title: w.metricAlertOver(incident.project_name, alert, group),
        detail: w.eventAlertLasted(duration(ended - started, locale)),
      }
    }
    // A level read over a window has long decimals (510.4998...): 6 digits say
    // it. The limit is what the person typed, shown whole.
    const number = new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 })
    const limit = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 })
    return {
      title: w.metricAlert(incident.project_name, alert, group),
      detail: w.metricAlertValue(
        data.metric ?? '',
        number.format(Number(data.value ?? 0)),
        data.minutes ?? 10,
        data.comparison === 'below' ? 'below' : 'above',
        limit.format(data.threshold ?? 0),
      ),
    }
  }
  if (incident.kind === 'payments_failing') {
    return event === 'resolve'
      ? {
          title: w.paymentsBack(incident.project_name),
          detail: w.paymentsLasted(duration(ended - started, locale)),
        }
      : {
          title: w.paymentsFailing(incident.project_name, data.percent ?? 0),
          detail: w.paymentsFailed(data.failed ?? 0, data.total ?? 0, data.minutes ?? 15),
        }
  }
  if (incident.kind === 'cost_runaway') {
    const usd = (cents: number) => formatMoney(cents, 'USD', locale)
    return event === 'resolve'
      ? {
          title: w.runawayOver(incident.project_name),
          detail: w.runawayLasted(duration(ended - started, locale)),
        }
      : {
          title: w.runaway(incident.project_name, data.times ?? 0),
          detail: w.runawaySpent(usd(data.spent ?? 0), usd(data.normal ?? 0)),
        }
  }
  if (incident.kind === 'free_tier') {
    const units = (n: number) =>
      new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n)
    const renews = data.renews
      ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
          new Date(`${data.renews}T12:00:00Z`),
        )
      : ''
    if (event === 'resolve') return { title: w.freeTierRenewed(name), detail: '' }
    return {
      title:
        data.stage === 'over'
          ? w.freeTierOver(incident.project_name, name)
          : w.freeTierNear(incident.project_name, name, Math.round(data.percent ?? 0)),
      detail: w.freeTierUsed(units(data.used ?? 0), data.free ? units(data.free) : '', renews),
    }
  }
  if (incident.kind === 'cost_budget') {
    if (event === 'resolve') return { title: w.budgetBack(incident.project_name), detail: '' }
    const money = (minor: number) => formatMoney(minor, data.currency ?? 'USD', locale)
    const forecast = money(data.forecast ?? 0)
    const budget = money(data.budget ?? 0)
    return {
      title:
        data.stage === 'over'
          ? w.budgetOver(incident.project_name, forecast, budget)
          : w.budgetNear(incident.project_name, forecast, budget),
      detail: w.budgetSpent(money(data.spent ?? 0), data.warn ?? 80),
    }
  }
  if (incident.kind === 'signups_dropped') {
    return event === 'resolve'
      ? {
          title: w.signupsBack(incident.project_name),
          detail: w.signupsLasted(duration(ended - started, locale)),
        }
      : {
          title: w.signupsDropped(incident.project_name, data.percent ?? 0),
          detail: w.signupsCount(data.count ?? 0, data.expected ?? 0),
        }
  }
  if (incident.kind === 'people_inactive') {
    return event === 'resolve'
      ? { title: w.inactiveBack(incident.project_name), detail: '' }
      : {
          title: w.inactiveRose(incident.project_name, data.percent ?? 0),
          detail: w.inactiveCount(data.count ?? 0, data.expected ?? 0, data.days ?? 14),
        }
  }
  if (incident.kind === 'log_volume') {
    if (event === 'resolve') {
      return {
        title: w.logVolumeBack(incident.project_name),
        detail: w.spikeLasted(duration(ended - started, locale)),
      }
    }
    const top = data.patterns?.[0]
    const pattern = top ? w.logPattern(top.example.slice(0, 120), top.count) : ''
    return data.reason === 'errors'
      ? {
          title: w.logErrors(incident.project_name, data.share ?? 0, data.minutes ?? 15),
          detail: [w.logErrorsNormal(data.errors ?? 0, data.normalShare ?? 0), pattern]
            .filter(Boolean)
            .join(' '),
        }
      : {
          title: w.logVolume(incident.project_name, data.count ?? 0, data.minutes ?? 15),
          detail: [w.logVolumeNormal(Math.round(data.normal ?? 0)), pattern]
            .filter(Boolean)
            .join(' '),
        }
  }
  if (incident.kind === 'export_failing') {
    const destination = data.name ?? ''
    return event === 'resolve'
      ? { title: w.exportBack(destination), detail: '' }
      : {
          title: w.exportFailing(destination, data.backfill ?? false),
          detail: w.exportError(data.error ?? ''),
        }
  }
  if (incident.kind === 'nps_dropped') {
    return event === 'resolve'
      ? { title: w.npsBack(incident.project_name), detail: '' }
      : {
          title: w.npsDropped(
            incident.project_name,
            Number(data.value ?? 0),
            Number(data.expected ?? 0),
          ),
          detail: w.npsAnswers(data.count ?? 0),
        }
  }
  if (incident.kind === 'email_problems') {
    return event === 'resolve'
      ? { title: w.emailBack(incident.project_name), detail: '' }
      : {
          title: w.emailProblems(
            incident.project_name,
            data.bouncePercent ?? 0,
            data.complaintPercent ?? 0,
          ),
          detail: w.emailProblemsDetail(
            data.emails ?? 0,
            data.bounced ?? 0,
            data.complained ?? 0,
            data.tags ?? [],
          ),
        }
  }
  if (incident.kind === 'email_dkim') {
    return event === 'resolve'
      ? { title: w.dkimBack(incident.project_name, name), detail: '' }
      : {
          title: w.dkimMissing(incident.project_name, name, data.status ?? 'missing'),
          detail: w.dkimDetail(data.selector ?? ''),
        }
  }
  if (incident.kind === 'email_onboarding') {
    const reason = data.reason === 'bouncing' ? 'bouncing' : 'missing'
    return event === 'resolve'
      ? { title: w.accessBack(incident.project_name), detail: '' }
      : {
          title:
            reason === 'bouncing'
              ? w.accessBouncing(incident.project_name, data.bouncePercent ?? 0)
              : w.accessMissing(incident.project_name),
          detail: w.accessDetail(
            data.signups ?? 0,
            reason,
            data.delivered ?? 0,
            data.usual ?? 0,
            data.bounced ?? 0,
            data.emails ?? 0,
          ),
        }
  }
  if (incident.kind === 'activation_dropped') {
    return event === 'resolve'
      ? { title: w.activationBack(incident.project_name), detail: '' }
      : {
          title: w.activationDropped(incident.project_name, data.percent ?? 0, data.usual ?? 0),
          detail: w.activationDetail(data.event ?? '', data.signups ?? 0, data.activated ?? 0),
        }
  }
  if (incident.kind === 'churn_involuntary') {
    const cash = (minor: number) => formatMoney(minor, data.currency ?? 'USD', locale)
    return event === 'resolve'
      ? { title: w.churnBack(incident.project_name), detail: '' }
      : {
          title: w.churnInvoluntary(incident.project_name, cash(data.lost ?? 0)),
          detail: w.churnDetail(data.churned ?? 0, data.share ?? 0, cash(data.usual ?? 0)),
        }
  }
  if (incident.kind === 'products_quiet') {
    const names = (data.products ?? []).map((p) => p.name).filter(Boolean)
    return event === 'resolve'
      ? { title: w.quietBack(), detail: '' }
      : {
          title: w.quietTogether(data.count ?? names.length),
          detail: w.quietWhich(names, data.all ?? false),
        }
  }
  if (incident.kind === 'login_failures') {
    return event === 'resolve'
      ? { title: w.loginsBack(incident.project_name), detail: '' }
      : {
          title: w.loginsSpiked(incident.project_name, data.count ?? 0),
          detail: w.loginsCount(data.event ?? '', data.expected ?? 0),
        }
  }
  if (incident.kind === 'paid_not_seen') {
    return event === 'resolve'
      ? { title: w.unseenBack(incident.project_name), detail: '' }
      : {
          title: w.unseenPaid(incident.project_name, data.count ?? 0),
          detail: w.unseenShare(data.count ?? 0, data.total ?? 0, data.usual ?? 0),
        }
  }
  if (incident.kind === 'checkout_errors') {
    return event === 'resolve'
      ? { title: w.checkoutBack(incident.project_name), detail: '' }
      : {
          title: w.checkoutErrors(incident.project_name, data.count ?? 0),
          detail: w.checkoutSales(data.total ?? 0, data.expected ?? 0, data.hours ?? 6),
        }
  }
  if (incident.kind === 'customer_unprofitable') {
    const money = (minor: number) => formatMoney(minor, data.currency ?? 'USD', locale)
    return event === 'resolve'
      ? { title: w.unprofitableBack(incident.project_name), detail: '' }
      : {
          title: w.unprofitable(incident.project_name, data.count ?? 0),
          detail: w.unprofitableTotals(money(data.cost ?? 0), money(data.revenue ?? 0)),
        }
  }
  if (incident.kind === 'pageviews_dropped') {
    return event === 'resolve'
      ? {
          title: w.pageviewsBack(incident.project_name),
          detail: w.pageviewsLasted(duration(ended - started, locale)),
        }
      : {
          title: w.pageviewsDropped(incident.project_name, data.percent ?? 0),
          detail: w.pageviewsServer(data.count ?? 0, data.expected ?? 0, data.server ?? 'spans'),
        }
  }
  if (incident.kind === 'container_down') {
    return event === 'resolve'
      ? {
          title: w.containerBack(incident.project_name, name),
          detail: w.containerLasted(duration(ended - started, locale)),
        }
      : {
          title: w.containerDown(incident.project_name, name),
          detail: w.containerDownStatus(
            data.platform ?? 'Coolify',
            containerWord(data.status ?? ''),
            data.status ?? '',
          ),
        }
  }
  if (incident.kind === 'container_restarting') {
    if (event === 'resolve')
      return {
        title: w.containerBack(incident.project_name, name),
        detail: w.containerLasted(duration(ended - started, locale)),
      }
    return {
      title: w.restarting(incident.project_name, name),
      detail: data.gaveUp
        ? w.restartingGaveUp(data.platform ?? 'Coolify')
        : w.restartingCount(data.count ?? 0, data.why ?? ''),
    }
  }
  if (incident.kind === 'disk_filling') {
    return event === 'resolve'
      ? { title: w.diskBack(incident.project_name, name), detail: '' }
      : {
          title: w.diskFilling(incident.project_name, name),
          detail: w.diskFillingDetail(data.percent ?? 0, data.hoursLeft ?? null, data.perDay ?? 0),
        }
  }
  if (incident.kind === 'deploy_failed') {
    return event === 'resolve'
      ? { title: w.deployBack(incident.project_name, name), detail: '' }
      : {
          title: w.deployFailed(incident.project_name, name),
          detail: w.deployFailedDetail((data.commit ?? '').slice(0, 7)),
        }
  }
  if (incident.kind.startsWith('security_')) {
    const severity = data.severity ?? (incident.kind.slice('security_'.length) as Severity)
    if (event === 'resolve')
      return { title: w.securityFixed(incident.project_name, severity), detail: '' }
    const findings = data.findings ?? []
    const shown = findings.slice(0, 5).map((f) => `${w.checks[f.check] ?? f.check} (${f.asset})`)
    if (findings.length > shown.length) shown.push(w.andMore(findings.length - shown.length))
    return {
      title: w.security(incident.project_name, severity, data.count ?? findings.length),
      detail: shown.join('; '),
    }
  }
  if (incident.kind === 'seo_blocked') {
    if (event === 'resolve') return { title: w.seoBlockedBack(incident.project_name), detail: '' }
    const findings = data.findings ?? []
    const shown = findings.slice(0, 5).map((f) => `${w.seoChecks[f.check] ?? f.check} (${f.asset})`)
    if (findings.length > shown.length) shown.push(w.andMore(findings.length - shown.length))
    return { title: w.seoBlocked(incident.project_name), detail: shown.join('; ') }
  }
  if (incident.kind === 'organic_dropped') {
    if (event === 'resolve') return { title: w.organicBack(incident.project_name), detail: '' }
    const findings = data.findings ?? []
    const named = [...new Set(findings.map((f) => w.seoChecks[f.check] ?? f.check))]
    return {
      title: w.organicDropped(incident.project_name, data.percent ?? 0),
      detail: [
        w.organicCount(data.count ?? 0, data.expected ?? 0),
        named.length > 0 ? w.organicMaybe(named.join(', ')) : '',
      ]
        .filter(Boolean)
        .join(' '),
    }
  }
  if (incident.kind === 'deploy_errors') {
    const what = [name, data.version || (data.commit ?? '').slice(0, 7)].filter(Boolean).join(' ')
    return event === 'resolve'
      ? { title: w.deployErrorsOver(incident.project_name, what), detail: '' }
      : {
          title: w.deployErrors(incident.project_name, what),
          detail: w.deployErrorsDetail(
            data.after ?? 0,
            data.before ?? 0,
            data.minutes ?? 30,
            data.newIssues ?? 0,
          ),
        }
  }
  if (incident.kind === 'deploy_signups') {
    const what = [name, data.version || (data.commit ?? '').slice(0, 7)].filter(Boolean).join(' ')
    return event === 'resolve'
      ? { title: w.deploySignupsOver(incident.project_name, what), detail: '' }
      : {
          title: w.deploySignups(incident.project_name, what),
          detail: w.deploySignupsDetail(data.count ?? 0, data.expected ?? 0, data.hours ?? 2),
        }
  }
  if (incident.kind === 'deploy_security') {
    const what = [name, data.version || (data.commit ?? '').slice(0, 7)].filter(Boolean).join(' ')
    if (event === 'resolve')
      return { title: w.deploySecurityOver(incident.project_name, what), detail: '' }
    const findings = data.findings ?? []
    const shown = findings.slice(0, 5).map((f) => `${w.checks[f.check] ?? f.check} (${f.asset})`)
    const count = data.count ?? findings.length
    if (count > shown.length) shown.push(w.andMore(count - shown.length))
    return {
      title: w.deploySecurity(incident.project_name, what, count),
      detail: `${shown.join('; ')}. ${w.deploySecurityMay}`,
    }
  }
  if (incident.kind === 'traffic_no_signups') {
    return event === 'resolve'
      ? {
          title: w.trafficNoSignupsOver(incident.project_name),
          detail: w.signupsLasted(duration(ended - started, locale)),
        }
      : {
          title: w.trafficNoSignups(incident.project_name, data.hours ?? 6),
          detail: w.trafficNoSignupsDetail(
            data.views ?? 0,
            data.usualViews ?? 0,
            data.expected ?? 0,
          ),
        }
  }
  if (incident.kind === 'traffic_no_charges') {
    return event === 'resolve'
      ? {
          title: w.trafficNoChargesOver(incident.project_name),
          detail: w.chargesLasted(duration(ended - started, locale)),
        }
      : {
          title: w.trafficNoCharges(incident.project_name, data.hours ?? 12),
          detail: w.trafficNoChargesDetail(
            data.views ?? 0,
            data.usualViews ?? 0,
            data.expected ?? 0,
          ),
        }
  }
  if (incident.kind === 'churn_after_errors') {
    if (event === 'resolve') return { title: w.churnErrorsOver(incident.project_name), detail: '' }
    const issues = (data.issues ?? []).map((i) => [i.type, i.value].filter(Boolean).join(': '))
    return {
      title: w.churnErrors(incident.project_name, data.hit ?? 0, data.count ?? 0),
      detail: w.churnErrorsDetail(data.percent ?? 0, data.usualPercent ?? 0, issues.join('; ')),
    }
  }
  if (incident.kind === 'ai_outgrows_revenue') {
    if (event === 'resolve') return { title: w.aiRevenueOver(incident.project_name), detail: '' }
    const usd = (dollars: number) => formatMoney(dollars * 100, 'USD', locale)
    return {
      title: w.aiRevenue(incident.project_name, data.percent ?? 0),
      detail: w.aiRevenueDetail(
        usd(data.aiWeek ?? 0),
        usd(data.aiUsual ?? 0),
        data.revenueRise ?? 0,
        data.share ?? null,
      ),
    }
  }
  if (incident.kind === 'domain_expiring') {
    return event === 'open'
      ? { title: w.domain(incident.project_name, name, data.days ?? 0), detail: '' }
      : { title: w.domainRenewed(incident.project_name, name), detail: '' }
  }
  if (incident.kind === 'dns_changed') {
    const list = (records?: string[]) => (records ?? []).join(', ').slice(0, 300) || '-'
    return {
      title: w.dnsChanged(name),
      detail: w.dnsChangedDetail(list(data.dnsBefore), list(data.dnsAfter)),
    }
  }
  if (incident.kind === 'monitor_slow') {
    const digits = new Intl.NumberFormat(locale)
    return event === 'open'
      ? {
          title: w.slow(name),
          detail: w.slowDetail(
            digits.format(data.ms ?? 0),
            digits.format(data.threshold ?? 0),
            data.checks ?? 0,
          ),
        }
      : { title: w.fast(name), detail: data.url ?? '' }
  }
  if (incident.kind === 'cert_expiring') {
    return event === 'open'
      ? { title: w.cert(name, data.days ?? 0), detail: data.url ?? '' }
      : { title: w.certRenewed(name), detail: data.url ?? '' }
  }
  if (event === 'resolve') {
    return { title: w.up(name), detail: w.wasDownFor(duration(ended - started, locale)) }
  }
  const title =
    incident.kind === 'heartbeat_missed'
      ? w.missed(name)
      : incident.kind === 'provider_down'
        ? w.provider(name)
        : w.down(name)
  const since = w.downFor(duration(now.getTime() - started, locale))
  const places =
    data.places && data.places.checked > 1
      ? w.downFrom(
          data.places.down.length,
          data.places.checked,
          data.places.down.map((name) => name || w.thisServer).join(', '),
        )
      : ''
  const shared =
    incident.kind === 'provider_down' && data.usedBy && data.usedBy.length > 0
      ? w.sharedOutage(data.usedBy.join(', '))
      : ''
  return {
    title,
    detail: [reason ? `${reason}.` : '', places, shared, since].filter(Boolean).join(' '),
  }
}

/** Kinds about a whole product, not a monitor: their title names the product and they link to the emergency. */
const PRODUCT_KINDS = new Set<string>([
  'manual',
  'container_down',
  'container_restarting',
  'disk_filling',
  'deploy_failed',
  'deploy_errors',
  'deploy_signups',
  'deploy_security',
  'traffic_no_signups',
  'traffic_no_charges',
  'churn_after_errors',
  'ai_outgrows_revenue',
  'error_spike',
  'key_event_stopped',
  'service_silent',
  'log_alert',
  'event_alert',
  'metric_alert',
  'payments_failing',
  'cost_runaway',
  'free_tier',
  'cost_budget',
  'signups_dropped',
  'pageviews_dropped',
  'people_inactive',
  'log_volume',
  'nps_dropped',
  'email_problems',
  'email_dkim',
  'email_onboarding',
  'activation_dropped',
  'churn_involuntary',
  'login_failures',
  'products_quiet',
  'paid_not_seen',
  'checkout_errors',
  'customer_unprofitable',
  'export_failing',
  'security_critical',
  'security_high',
  'security_medium',
  'security_low',
  'seo_blocked',
  'organic_dropped',
])

export function failureText(code: string, locale: AlertLocale): string {
  const failure = failureOf(code)
  return words[locale].failure[failure.key](failure.values ?? {})
}

/**
 * The message a channel gets for one or several incidents of the same event.
 * Ten products down at once (a provider outage) arrive as one message listing
 * them, not ten.
 */
export function alertMessage(
  incidents: PendingIncident[],
  event: AlertEvent,
  options: {
    now: Date
    locale: AlertLocale
    panelUrl: string
    /** Providers down now per product id, said under the emergencies they may explain. */
    providersDown?: Map<string, string[]>
  },
): AlertMessage {
  const { now, locale, panelUrl } = options
  /** The provider line under one opened emergency, or '' when none applies. */
  const providerLine = (incident: PendingIncident) => {
    if (event !== 'open' || incident.kind === 'provider_down' || incident.kind === 'new_issue')
      return ''
    const names = options.providersDown?.get(incident.project_id) ?? []
    return names.length > 0 ? words[locale].providersDown(names, 1) : ''
  }
  const w = words[locale]
  const base = panelUrl.replace(/\/+$/, '')
  const [first] = incidents
  if (!first) throw new Error('alertMessage needs at least one incident')
  const notices = incidents.every((i) => NOTICE_KINDS.includes(i.kind as IncidentKind))
  const newIssues = incidents.every((i) => i.kind === 'new_issue')
  const severity = event === 'open' ? (notices ? 'info' : 'critical') : 'resolved'

  const items = incidents.map((incident) => ({
    key: incident.id,
    title: describe(incident, event, now, locale).title,
    product: incident.project_name,
  }))

  if (incidents.length === 1) {
    const line = describe(first, event, now, locale)
    const runbook = event === 'open' ? (first.data as IncidentData | null)?.runbook?.trim() : null
    return {
      severity,
      title: line.title,
      body: [
        line.detail,
        providerLine(first),
        runbook
          ? w.runbook(runbook.slice(0, RUNBOOK_IN_MESSAGE), runbook.length > RUNBOOK_IN_MESSAGE)
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      project: { id: first.project_id, name: first.project_name },
      url:
        first.kind === 'new_issue'
          ? `${base}/p/${first.project_slug}/errors/${(first.data as IncidentData | null)?.issueId ?? ''}`
          : PRODUCT_KINDS.has(first.kind)
            ? `${base}/p/${first.project_slug}/emergencies/${first.id}`
            : `${base}/p/${first.project_slug}/uptime`,
      occurredAt: now,
      buttons: { ...w.buttons },
      items,
    }
  }

  const monitorsOnly = incidents.every(
    (i) => i.kind === 'monitor_down' || i.kind === 'heartbeat_missed' || i.kind === 'provider_down',
  )
  const title = newIssues
    ? w.newIssues(incidents.length)
    : monitorsOnly
      ? event === 'open'
        ? w.manyDown(incidents.length)
        : w.manyUp(incidents.length)
      : event === 'open'
        ? w.many(incidents.length)
        : w.manyResolved(incidents.length)
  const lines = incidents.map((incident) => {
    const line = describe(incident, event, now, locale)
    const title =
      incident.kind === 'new_issue' || PRODUCT_KINDS.has(incident.kind)
        ? line.title
        : `${incident.project_name}: ${line.title}`
    return `• ${title}. ${line.detail}`.trim()
  })
  // One line for all of them: ten products that use OpenAI read it once.
  const providers = [
    ...new Set(
      incidents.flatMap((incident) =>
        providerLine(incident) ? (options.providersDown?.get(incident.project_id) ?? []) : [],
      ),
    ),
  ]
  const using = new Set(
    incidents.filter((incident) => providerLine(incident)).map((incident) => incident.project_id),
  )
  if (providers.length > 0) lines.push('', w.providersDown(providers, using.size))
  return {
    severity,
    title,
    body: lines.join('\n'),
    url: newIssues ? `${base}/all/errors` : monitorsOnly ? `${base}/all/uptime` : `${base}/all`,
    occurredAt: now,
    buttons: { ...w.buttons },
    items,
  }
}

/**
 * The message for someone called by an escalation step (on call, a chosen
 * person or a channel): the same as the alert, opened by why they get it.
 * `waited` is how long nobody took it, from the second step on.
 */
/**
 * The "I'm on it" line of an e-mail written to one person: a link signed for
 * them and the emergencies, valid for a day. Undefined without emergencies.
 */
export function takeLine(
  locale: AlertLocale,
  input: {
    panelUrl: string
    secret: string
    orgId: string
    userId: string
    incidentIds: string[]
    at: Date
  },
): AlertMessage['take'] {
  if (input.incidentIds.length === 0) return undefined
  return {
    label: words[locale].takeByEmail,
    url: takeLinkUrl(input.panelUrl, input.secret, {
      org: input.orgId,
      user: input.userId,
      incidents: input.incidentIds,
      until: input.at.getTime() + TAKE_LINK_TTL_MS,
    }),
  }
}

export function pageMessage(
  incidents: PendingIncident[],
  options: {
    now: Date
    locale: AlertLocale
    panelUrl: string
    waitedMs: number | null
    providersDown?: Map<string, string[]>
  },
): AlertMessage {
  const message = alertMessage(incidents, 'open', options)
  const w = words[options.locale]
  const why = options.waitedMs ? w.pagedAgain(duration(options.waitedMs, options.locale)) : w.paged
  return { ...message, body: [why, message.body].filter(Boolean).join('\n\n') }
}

/** What a chat message shows once its emergency changed elsewhere, in the channel's language. */
export function chatLine(
  state: { takers: string[]; over: boolean; closedBy: string | null },
  locale: AlertLocale,
): { line: string; left: ('take' | 'resolve')[] } | null {
  const w = words[locale]
  if (state.over) {
    return { line: state.closedBy ? w.chatClosedBy(state.closedBy) : w.chatResolved, left: [] }
  }
  if (state.takers.length === 0) return null
  return { line: w.chatTook(state.takers), left: ['resolve'] }
}
