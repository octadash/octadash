import { areaRetention, type RetentionArea } from '@octadash/db'
import { getLocale, getTranslations } from 'next-intl/server'
import { PeriodPicker } from '@/components/period-picker'
import {
  dayIn,
  PERIOD_LISTS,
  type PeriodChoice,
  type PeriodList,
  type Preset,
  type Range,
  sameChoice,
} from '@/lib/period'
import { services } from '@/server/context'

const DAY = 86_400_000

/** The longest any of these products keeps the area's data, in days. */
async function longestKept(area: RetentionArea, projectIds: string[]): Promise<number | undefined> {
  if (projectIds.length === 0) return undefined
  try {
    const days = await areaRetention(services().db, area, projectIds)
    return Math.max(...days.values())
  } catch {
    return undefined
  }
}

/** "1–15 Nov" or "28 Oct – 3 Nov 2025": a range of days, short. */
export function formatDays(from: string, to: string, locale: string, today: string): string {
  const sameYear = from.slice(0, 4) === today.slice(0, 4) && to.slice(0, 4) === today.slice(0, 4)
  const format = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: sameYear ? undefined : 'numeric',
    timeZone: 'UTC',
  })
  const a = new Date(`${from}T00:00:00Z`)
  const b = new Date(`${to}T00:00:00Z`)
  return from === to ? format.format(a) : format.formatRange(a, b)
}

/**
 * The words of a period for a page's sentences: "in the last 7 days", "Last 7
 * days", "the 7 days before", and for a range "1–15 Nov" and "the 15 days
 * before".
 */
export async function periodWords(range: Range, timeZone: string) {
  const t = await getTranslations('period')
  const locale = await getLocale()
  const today = dayIn(new Date(), timeZone)
  const choice = range.choice
  if (choice.id === 'custom') {
    const days = formatDays(range.days.from, range.days.to, locale, today)
    return {
      in: t('in.custom', { range: days }),
      title: t('title.custom', { range: days }),
      previous: t('previous.custom', { days: range.days.count }),
      short: days,
    }
  }
  return {
    in: t(`in.${choice.id}`),
    title: t(`title.${choice.id}`),
    previous: t(`previous.${choice.id}`),
    short: t(`presets.${choice.id}`),
  }
}

/**
 * The period picker of a page: its presets and Custom. `href` gives the
 * page's address for a choice, with everything else kept.
 */
export async function PeriodNav({
  choice,
  href,
  timeZone,
  periods = 'standard',
  kept,
  keptDays: fixedKept,
}: {
  choice: PeriodChoice
  href: (choice: PeriodChoice) => string
  timeZone: string
  /** Which of the approved lists the page offers; never a list of its own. */
  periods?: PeriodList
  /** The data the page reads, so days older than it is kept cannot be picked. */
  kept?: { area: RetentionArea; projectIds: string[] }
  /** Or the days it is kept, when the page knows them. */
  keptDays?: number
}) {
  const keptDays = kept ? await longestKept(kept.area, kept.projectIds) : fixedKept
  const t = await getTranslations('period')
  const locale = await getLocale()
  const now = new Date()
  const today = dayIn(now, timeZone)
  const minDay = keptDays ? dayIn(new Date(now.getTime() - (keptDays - 1) * DAY), timeZone) : null
  return (
    <PeriodPicker
      label={t('label')}
      presets={(PERIOD_LISTS[periods] as readonly Preset[]).map((id) => ({
        id,
        label: t(`presets.${id}`),
        href: href({ id, chosen: true }),
        current: sameChoice(choice, { id }),
      }))}
      custom={{
        current: choice.id === 'custom' ? { from: choice.from, to: choice.to } : null,
        currentLabel:
          choice.id === 'custom' ? formatDays(choice.from, choice.to, locale, today) : null,
        hrefTemplate: href({ id: 'custom', from: '__FROM__', to: '__TO__' }),
        minDay,
        maxDay: today,
        locale,
        labels: {
          button: t('presets.custom'),
          title: t('picker.title'),
          hint: t('picker.hint'),
          apply: t('picker.apply'),
          cancel: t('picker.cancel'),
          kept: keptDays ? t('picker.kept', { days: keptDays }) : null,
        },
      }}
    />
  )
}
