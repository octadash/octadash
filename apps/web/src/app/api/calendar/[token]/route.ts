import {
  coversOf,
  findCalendarFeed,
  listOverrides,
  listSchedules,
  shiftsBetween,
} from '@octadash/db'
import { calendarFeed } from '@/lib/calendar'
import { services } from '@/server/context'
import { mustTurnOnTwoStep } from '@/server/two-step'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const DAY = 86_400_000
/** Turns from a week back to three months ahead. */
const BACK_DAYS = 7
const AHEAD_DAYS = 92

const WORDS = {
  en: { name: (org: string) => `On call · ${org}`, turn: 'On call', cover: 'On call (covering)' },
  'pt-BR': {
    name: (org: string) => `Plantão · ${org}`,
    turn: 'Plantão',
    cover: 'Plantão (cobrindo)',
  },
}

/**
 * `GET /api/calendar/<token>`: the person's own on-call turns in every
 * schedule of the organization, as a calendar to subscribe to. The token is
 * the whole permission: it stops when a new one is made or the person leaves.
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const { db } = services()
  const feed = await findCalendarFeed(db, token.replace(/\.ics$/, ''))
  if (!feed) return new Response('Not found', { status: 404 })
  // Like tokens, the link stops while the organization requires two-step
  // sign-in and this person has not turned it on.
  if (await mustTurnOnTwoStep(feed.orgId, feed.userId)) {
    return new Response('Not found', { status: 404 })
  }
  const lang = new URL(request.url).searchParams.get('lang') === 'pt-BR' ? 'pt-BR' : 'en'
  const w = WORDS[lang]
  const now = new Date()
  const from = new Date(now.getTime() - BACK_DAYS * DAY)
  const to = new Date(now.getTime() + AHEAD_DAYS * DAY)
  const [schedules, overrides, org] = await Promise.all([
    listSchedules(db, feed.orgId),
    listOverrides(db, feed.orgId, from),
    db
      .selectFrom('auth_organization')
      .select('name')
      .where('id', '=', feed.orgId)
      .executeTakeFirst(),
  ])
  const events = schedules.flatMap((schedule) =>
    shiftsBetween(schedule, coversOf(overrides, schedule.id), from, to)
      .filter((shift) => shift.userId === feed.userId)
      .map((shift) => ({
        uid: `${schedule.id}-${shift.from.getTime()}-${shift.override ? 'o' : 't'}@octadash`,
        from: shift.from,
        to: shift.to,
        summary: `${shift.override ? w.cover : w.turn}: ${schedule.name}`,
      })),
  )
  return new Response(calendarFeed(w.name(org?.name ?? 'Octadash'), events, now), {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'cache-control': 'private, max-age=300',
    },
  })
}
