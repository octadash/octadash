import { formatMoney } from '@octadash/core/money'
import type { AlertMessage } from '@octadash/integrations'
import { type AlertLocale, describe } from './alert-text'
import type { SummaryCompare, SummaryData, SummaryProduct } from './summary'

/**
 * The words of the daily summary, in each language a channel can be set to.
 * One block per product that showed something, then one line with the quiet
 * ones, so ten products stay readable in a phone notification.
 */
interface Words {
  title: (day: string) => string
  openNow: (count: number) => string
  signal: string
  uptime: string
  emergencies: (count: number) => string
  visitors: string
  signups: string
  errors: string
  newIssues: (count: number) => string
  paid: string
  ai: string
  same: string
  dayBefore: string
  quiet: (names: string) => string
  allQuiet: string
  noProducts: string
  incomplete: string
  levels: (month: string) => string
  target: (target: string, met: boolean | null) => string
}

const words: Record<AlertLocale, Words> = {
  en: {
    title: (day) => `Summary of ${day}`,
    openNow: (n) => (n === 1 ? 'Open now:' : `Open now (${n}):`),
    signal: 'signal',
    uptime: 'Uptime',
    emergencies: (n) => (n === 1 ? '1 emergency' : `${n} emergencies`),
    visitors: 'Visitors',
    signups: 'Sign-ups',
    errors: 'Errors',
    newIssues: (n) => (n === 1 ? '1 new issue' : `${n} new issues`),
    paid: 'Paid',
    ai: 'AI',
    same: 'same',
    dayBefore: 'day before',
    quiet: (names) => `Nothing received from ${names}.`,
    allQuiet: 'A quiet day: nothing received from any product.',
    noProducts: 'No products yet.',
    incomplete: 'Some numbers are missing: ClickHouse did not answer.',
    levels: (month) => `Service levels of ${month}:`,
    target: (target, met) => `target ${target}${met === null ? '' : met ? ', met' : ', missed'}`,
  },
  'pt-BR': {
    title: (day) => `Resumo de ${day}`,
    openNow: (n) => (n === 1 ? 'Aberto agora:' : `Abertos agora (${n}):`),
    signal: 'sinal',
    uptime: 'Disponibilidade',
    emergencies: (n) => (n === 1 ? '1 emergência' : `${n} emergências`),
    visitors: 'Visitantes',
    signups: 'Cadastros',
    errors: 'Erros',
    newIssues: (n) => (n === 1 ? '1 problema novo' : `${n} problemas novos`),
    paid: 'Pago',
    ai: 'IA',
    same: 'igual',
    dayBefore: 'dia anterior',
    quiet: (names) => `Nada recebido de ${names}.`,
    allQuiet: 'Dia tranquilo: nada recebido de nenhum produto.',
    noProducts: 'Nenhum produto ainda.',
    incomplete: 'Faltam alguns números: o ClickHouse não respondeu.',
    levels: (month) => `Níveis de serviço de ${month}:`,
    target: (target, met) =>
      `meta ${target}${met === null ? '' : met ? ', cumprida' : ', não cumprida'}`,
  },
}

function change({ now, before }: SummaryCompare, w: Words, number: (n: number) => string) {
  if (before === 0) return `(${w.dayBefore} ${number(0)})`
  const percent = Math.round(((now - before) / before) * 100)
  if (percent === 0) return `(${w.same})`
  return `(${percent > 0 ? '+' : ''}${percent}%)`
}

function productLines(product: SummaryProduct, locale: AlertLocale, currency: string): string[] {
  const w = words[locale]
  const number = (n: number) => new Intl.NumberFormat(locale).format(n)
  // Never rounded: a product that spent US$ 0.0042 on AI does not read US$ 0.00.
  const money = (minor: number) => formatMoney(minor, currency, locale)
  const usd = (dollars: number) => formatMoney(dollars * 100, 'USD', locale)
  const percent = new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 2,
  })

  const health: string[] = []
  if (product.uptime !== null) health.push(`${w.uptime} ${percent.format(product.uptime)}`)
  if (product.emergencies > 0) health.push(w.emergencies(product.emergencies))
  const people: string[] = []
  if (product.visitors)
    people.push(
      `${w.visitors} ${number(product.visitors.now)} ${change(product.visitors, w, number)}`,
    )
  if (product.signups)
    people.push(`${w.signups} ${number(product.signups.now)} ${change(product.signups, w, number)}`)
  const errors: string[] = []
  if (product.errors) {
    errors.push(`${w.errors} ${number(product.errors.now)} ${change(product.errors, w, number)}`)
    if (product.errors.newIssues > 0) errors.push(w.newIssues(product.errors.newIssues))
  }
  const spend: string[] = []
  if (product.paid)
    spend.push(`${w.paid} ${money(product.paid.now)} ${change(product.paid, w, money)}`)
  if (product.ai) spend.push(`${w.ai} ${usd(product.ai.now)} ${change(product.ai, w, usd)}`)
  return [health, people, errors, spend].filter((l) => l.length > 0).map((l) => l.join(' · '))
}

/** The day as people say it: "Friday, November 27". */
function dayText(day: string, locale: AlertLocale) {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`))
}

export function summaryMessage(
  data: SummaryData,
  options: { now: Date; locale: AlertLocale; panelUrl: string },
): AlertMessage {
  const { now, locale, panelUrl } = options
  const w = words[locale]
  const blocks: string[] = []

  if (data.open.length > 0) {
    const lines = data.open.map((incident) => {
      const line = describe(incident, 'open', now, locale)
      const title = line.title.includes(incident.project_name)
        ? line.title
        : `${incident.project_name}: ${line.title}`
      const signal = incident.level === 'signal' ? ` (${w.signal})` : ''
      return `• ${title}${signal}. ${line.detail}`.trim()
    })
    blocks.push([w.openNow(data.open.length), ...lines].join('\n'))
  }

  const quiet: string[] = []
  for (const product of data.products) {
    const lines = productLines(product, locale, data.currency)
    if (lines.length === 0) quiet.push(product.name)
    else blocks.push([product.name, ...lines].join('\n'))
  }
  if (data.products.length === 0) blocks.push(w.noProducts)
  else if (quiet.length === data.products.length) blocks.push(w.allQuiet)
  else if (quiet.length > 0)
    blocks.push(w.quiet(new Intl.ListFormat(locale, { type: 'conjunction' }).format(quiet)))
  if (data.month) {
    const monthName = new Intl.DateTimeFormat(locale, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${data.month.month}-15T12:00:00Z`))
    // Truncated, never rounded up: 99.996% must not read as 100%.
    const pct = (value: number) =>
      `${new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(Math.floor(value * 1000) / 1000)}%`
    const lines = data.month.products.map((p) => {
      const value = p.availability === null ? '–' : pct(p.availability)
      const target = p.target === null ? '' : ` (${w.target(pct(p.target), p.met)})`
      return `• ${p.name} ${value}${target}`
    })
    blocks.push([w.levels(monthName), ...lines].join('\n'))
  }
  if (!data.complete) blocks.push(w.incomplete)

  return {
    type: 'summary',
    severity: data.open.some((i) => i.level === 'emergency') ? 'warning' : 'info',
    title: w.title(dayText(data.day, locale)),
    body: blocks.join('\n\n'),
    url: `${panelUrl.replace(/\/+$/, '')}/all`,
    occurredAt: now,
  }
}
