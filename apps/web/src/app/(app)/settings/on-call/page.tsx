import { getOrganizationSettings, type Hours, hasCalendarFeed } from '@octadash/db'
import { CalendarClockIcon, PlusIcon, SirenIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import {
  CalendarFeed,
  DeleteButton,
  OverrideDialog,
  PolicyDialog,
  ScheduleDialog,
} from '@/components/oncall'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { daysText, localValue } from '@/lib/oncall'
import { timeZoneGroups } from '@/lib/region'
import { services } from '@/server/context'
import { loadOnCall } from '@/server/oncall'
import { canManage, canOperate, requireWholeOrg } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onCall')
  return { title: t('title') }
}

/**
 * Settings › On call: the schedules (who is on call now and next, the turns
 * and covers to come), the escalation policies (who is called, step by step,
 * when nobody takes an emergency) and each person's calendar link. With no
 * schedule and no policy, emergencies go to the channels only, as before.
 */
export default async function OnCallPage() {
  const { org, user } = await requireWholeOrg()
  const { db } = services()
  const now = new Date()
  const [data, settings, feed, t, locale] = await Promise.all([
    loadOnCall(org.id, now),
    getOrganizationSettings(db, org.id),
    hasCalendarFeed(db, org.id, user.id),
    getTranslations('onCall'),
    getLocale(),
  ])
  const manage = canManage(org.role)
  // A viewer only reads: no override of their own either.
  const operate = canOperate(org.role)
  const zones = timeZoneGroups(now)
  const people = data.members.map((m) => ({ id: m.id, name: m.name }))
  const when = (at: Date, timeZone: string) =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
    }).format(at)
  const today = localValue(now, settings.timeZone).slice(0, 10)
  const hoursText = (hours: Hours) =>
    t('schedules.hours', {
      days: daysText(hours.days, locale, { every: t('days.every'), weekdays: t('days.weekdays') }),
      from: hours.from,
      to: hours.to,
    })
  const hourAhead = new Date(Math.ceil(now.getTime() / 3_600_000) * 3_600_000)

  const newSchedule = manage && (
    <ScheduleDialog
      people={people}
      zones={zones}
      defaults={{ timeZone: settings.timeZone, startsOn: today }}
      trigger={
        <Button>
          <PlusIcon data-icon="inline-start" aria-hidden />
          {t('schedules.new')}
        </Button>
      }
    />
  )

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <SettingsHeader title={t('title')} intro={t('intro')} action={newSchedule} />

      <section aria-labelledby="schedules" className="flex flex-col gap-3">
        <h2 id="schedules" className="font-display text-lg font-semibold">
          {t('schedules.title')}
        </h2>
        {data.schedules.length === 0 ? (
          <Empty className="border border-dashed border-border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CalendarClockIcon aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{t('schedules.emptyTitle')}</EmptyTitle>
              <EmptyDescription>
                {manage ? t('schedules.empty') : t('schedules.emptyMember')}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="flex flex-col gap-4">
            {data.schedules.map((s) => (
              <li
                key={s.id}
                className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <h3 className="text-base font-semibold">{s.name}</h3>
                    <p className="text-xs text-muted-foreground">
                      {t('schedules.rule', {
                        days: s.shiftDays,
                        time: s.handoffTime,
                        zone: s.timeZone,
                      })}
                      {s.hours && ` · ${hoursText(s.hours)}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {operate && (
                      <OverrideDialog
                        schedule={s}
                        people={people}
                        me={user.id}
                        manage={manage}
                        defaults={{
                          from: localValue(hourAhead, s.timeZone),
                          to: localValue(new Date(hourAhead.getTime() + 86_400_000), s.timeZone),
                        }}
                      />
                    )}
                    {manage && (
                      <>
                        <ScheduleDialog
                          schedule={{
                            ...s,
                            members: s.members.map((m) => m.id),
                            layers: s.layers.map((l) => ({
                              ...l,
                              members: l.members.map((m) => m.id),
                            })),
                          }}
                          people={people}
                          zones={zones}
                          defaults={{ timeZone: s.timeZone, startsOn: s.startsOn }}
                          trigger={
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={t('schedules.editLabel', { name: s.name })}
                            >
                              {t('schedules.edit')}
                            </Button>
                          }
                        />
                        <DeleteButton id={s.id} name={s.name} kind="schedule" />
                      </>
                    )}
                  </div>
                </div>

                <p className="text-sm" role="status">
                  {s.now
                    ? t(s.now.override ? 'schedules.nowCovering' : 'schedules.now', {
                        name: s.now.name,
                        until: when(s.now.to, s.timeZone),
                      })
                    : t(`schedules.${s.nobody ?? 'notStarted'}`, {
                        date: s.startsOn,
                        time: s.handoffTime,
                      })}
                </p>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <h4 className="text-xs font-medium text-muted-foreground">
                      {s.layers.length > 0 ? t('schedules.firstLayer') : t('schedules.order')}
                    </h4>
                    <Rotation members={s.members} left={t('schedules.left')} />
                    {s.layers.map((layer, i) => (
                      <div
                        key={`${layer.name}-${layer.timeZone}-${layer.startsOn}-${layer.members.map((m) => m.id).join()}`}
                        className="mt-2 flex flex-col gap-1"
                      >
                        <h4 className="text-xs font-medium text-muted-foreground">
                          {t('schedules.layer', { n: i + 2, name: layer.name })}
                        </h4>
                        <p className="text-xs text-muted-foreground">
                          {t('schedules.rule', {
                            days: layer.shiftDays,
                            time: layer.handoffTime,
                            zone: layer.timeZone,
                          })}
                          {` · ${layer.hours ? hoursText(layer.hours) : t('schedules.allHours')}`}
                        </p>
                        <Rotation members={layer.members} left={t('schedules.left')} />
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-col gap-1">
                    <h4 className="text-xs font-medium text-muted-foreground">
                      {t('schedules.next')}
                    </h4>
                    {s.upcoming.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t('schedules.noNext')}</p>
                    ) : (
                      <ul className="flex flex-col gap-0.5 text-sm">
                        {s.upcoming.slice(0, 4).map((shift) => (
                          <li key={`${shift.from.getTime()}-${shift.userId}`}>
                            {when(shift.from, s.timeZone)} · {shift.name}
                            {shift.override && (
                              <Badge variant="secondary" className="ml-2">
                                {t('schedules.covering')}
                              </Badge>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {s.overrides.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <h4 className="text-xs font-medium text-muted-foreground">
                      {t('schedules.overrides')}
                    </h4>
                    <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                      {s.overrides.map((o) => (
                        <li
                          key={o.id}
                          className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-sm"
                        >
                          <span className="flex-1">
                            {t('schedules.override', {
                              name: o.name,
                              from: when(o.startsAt, s.timeZone),
                              to: when(o.endsAt, s.timeZone),
                            })}
                            {o.note && <span className="text-muted-foreground"> · {o.note}</span>}
                          </span>
                          {(manage ||
                            (operate && (o.userId === user.id || o.createdBy === user.id))) && (
                            <DeleteButton id={o.id} name={o.name} kind="override" />
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="policies" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h2 id="policies" className="font-display text-lg font-semibold">
              {t('policies.title')}
            </h2>
            <p className="max-w-2xl text-sm text-muted-foreground">{t('policies.intro')}</p>
          </div>
          {manage && (
            <PolicyDialog
              schedules={data.schedules.map((s) => ({ id: s.id, name: s.name }))}
              people={people}
              channels={data.channels.filter((c) => c.enabled)}
              products={data.products}
              groups={data.groups}
              trigger={
                <Button variant="outline">
                  <PlusIcon data-icon="inline-start" aria-hidden />
                  {t('policies.new')}
                </Button>
              }
            />
          )}
        </div>
        {data.policies.length > 0 && !data.hasEmailChannel && (
          <p role="note" className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
            {t.rich('policies.noEmail', {
              link: (chunks) => (
                <Link href="/settings/channels" className="underline">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        )}
        {data.policies.length === 0 ? (
          <Empty className="border border-dashed border-border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SirenIcon aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{t('policies.emptyTitle')}</EmptyTitle>
              <EmptyDescription>{t('policies.empty')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="flex flex-col gap-3">
            {data.policies.map((p) => (
              <li
                key={p.id}
                className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <h3 className="flex items-center gap-2 text-base font-semibold">
                      {p.name}
                      {!p.enabled && <Badge variant="outline">{t('policies.off')}</Badge>}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {p.covers.products.length + p.covers.groups.length === 0
                        ? t('policies.coversAll')
                        : t('policies.coversSome', {
                            list: [...p.covers.groups, ...p.covers.products].join(', '),
                          })}
                    </p>
                  </div>
                  {manage && (
                    <div className="flex gap-1">
                      <PolicyDialog
                        policy={p}
                        schedules={data.schedules.map((s) => ({ id: s.id, name: s.name }))}
                        people={people}
                        channels={data.channels.filter((c) => c.enabled)}
                        products={data.products}
                        groups={data.groups}
                        trigger={
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={t('policies.editLabel', { name: p.name })}
                          >
                            {t('policies.edit')}
                          </Button>
                        }
                      />
                      <DeleteButton id={p.id} name={p.name} kind="policy" />
                    </div>
                  )}
                </div>
                <ol className="flex flex-col gap-1 text-sm">
                  {p.steps.map((step, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id; their place is who they are
                    <li key={i}>
                      {t('policies.step', {
                        n: i + 1,
                        who:
                          p.stepNames[i]
                            ?.map((target) =>
                              target.kind === 'oncall'
                                ? t('policies.onCallIn', { name: target.name })
                                : target.name,
                            )
                            .join(', ') ?? '',
                        minutes: step.minutes,
                        last: i === p.steps.length - 1 ? 'yes' : 'no',
                      })}
                    </li>
                  ))}
                </ol>
                {p.repeat > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {t('policies.repeats', { count: p.repeat })}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <SettingsCard title={t('calendar.title')}>
        <p className="text-sm text-muted-foreground">{t('calendar.intro')}</p>
        <CalendarFeed has={Boolean(feed)} lang={locale === 'pt-BR' ? 'pt-BR' : 'en'} />
      </SettingsCard>
    </div>
  )
}

/** A rotation in turn order; people who left are struck through (they are skipped). */
function Rotation({
  members,
  left,
}: {
  members: { id: string; name: string; left: boolean }[]
  left: string
}) {
  return (
    <ol className="flex flex-col gap-0.5 text-sm">
      {members.map((m, i) => (
        <li key={m.id} className={m.left ? 'text-muted-foreground line-through' : ''}>
          {i + 1}. {m.name}
          {m.left && <span className="sr-only"> ({left})</span>}
          {m.left && (
            <Badge variant="outline" className="ml-2 no-underline">
              {left}
            </Badge>
          )}
        </li>
      ))}
    </ol>
  )
}
