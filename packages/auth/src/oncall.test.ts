import {
  addOverride,
  claimDueEscalations,
  createDb,
  createGroup,
  createProject,
  deletePolicy,
  findCalendarFeed,
  listOverrides,
  listPolicies,
  listResponseRows,
  listSchedules,
  onCallNow,
  openIncident,
  openManualIncident,
  peopleOf,
  responseStats,
  rotateCalendarFeed,
  savePolicy,
  saveSchedule,
  setEscalation,
  startEscalation,
  stopCalendarFeed,
  takeIncidents,
} from '@octadash/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000e1'
const other = '00000000-0000-4000-8000-0000000000e2'

describe.skipIf(!url)('on call (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const users: Record<string, string> = {}
  const clean = async () => {
    const orgs = [org, other]
    await pool.query('delete from auth_member where "organizationId" = any($1)', [orgs])
    await pool.query("delete from auth_user where email like '%@oncall.test'")
    await pool.query('delete from auth_organization where id = any($1)', [orgs])
    await db.deleteFrom('project').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('oncall_schedule').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('escalation_policy').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('calendar_feed').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('product_group').where('org_id', 'in', orgs).execute()
  }

  beforeAll(async () => {
    await migrateAll(db, pool)
    await clean()
    for (const id of [org, other]) {
      await pool.query(
        'insert into auth_organization (id, name, slug, "createdAt") values ($1, $2, $3, now())',
        [id, id, id],
      )
    }
    for (const name of ['Ana', 'Bruno', 'Outsider']) {
      const { rows } = await pool.query<{ id: string }>(
        `insert into auth_user (name, email, "emailVerified", "createdAt", "updatedAt")
        values ($1, $2, false, now(), now()) returning id`,
        [name, `${name.toLowerCase()}@oncall.test`],
      )
      users[name] = rows[0]?.id as string
      await pool.query(
        'insert into auth_member ("organizationId", "userId", role, "createdAt") values ($1, $2, $3, now())',
        [name === 'Outsider' ? other : org, users[name], 'member'],
      )
    }
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('a schedule says who is on call, skipping people who left, and overrides win', async () => {
    const id = await saveSchedule(db, org, null, {
      name: 'Primary',
      timeZone: 'America/Sao_Paulo',
      members: [users.Ana as string, users.Outsider as string, users.Bruno as string],
      shiftDays: 7,
      startsOn: '2026-12-07',
      handoffTime: '09:00',
      hours: null,
      layers: [],
    })
    expect(id).toBeTruthy()
    const [schedule] = await listSchedules(db, org)
    expect(schedule?.members).toEqual([users.Ana, users.Bruno])
    expect(schedule?.savedMembers).toHaveLength(3)

    const at = new Date('2026-12-16T03:00:00Z')
    expect((await onCallNow(db, org, at)).get(id as string)?.userId).toBe(users.Bruno)

    expect(
      await addOverride(db, other, {
        scheduleId: id as string,
        userId: users.Ana as string,
        startsAt: at,
        endsAt: new Date(+at + 3_600_000),
        note: null,
        createdBy: null,
      }),
    ).toBeNull()
    await addOverride(db, org, {
      scheduleId: id as string,
      userId: users.Ana as string,
      startsAt: new Date(+at - 60_000),
      endsAt: new Date(+at + 3_600_000),
      note: 'Bruno is on a flight',
      createdBy: users.Bruno as string,
    })
    expect((await listOverrides(db, org, at)).map((o) => o.note)).toEqual(['Bruno is on a flight'])
    expect((await onCallNow(db, org, at)).get(id as string)).toMatchObject({
      userId: users.Ana,
      override: true,
    })
  })

  it('a layer over the rotation covers its hours, people who left skipped in it too', async () => {
    const id = await saveSchedule(db, org, null, {
      name: 'Layered',
      timeZone: 'America/Sao_Paulo',
      members: [users.Bruno as string],
      shiftDays: 7,
      startsOn: '2026-12-07',
      handoffTime: '09:00',
      hours: null,
      layers: [
        {
          name: 'Office',
          timeZone: 'America/Sao_Paulo',
          members: [users.Outsider as string, users.Ana as string],
          shiftDays: 7,
          startsOn: '2026-12-07',
          handoffTime: '09:00',
          hours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' },
        },
      ],
    })
    const saved = (await listSchedules(db, org)).find((s) => s.id === id)
    expect(saved?.layers[0]).toMatchObject({
      name: 'Office',
      members: [users.Ana],
      savedMembers: [users.Outsider, users.Ana],
      hours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' },
    })
    // Wednesday 12:00 in São Paulo: the office layer; 23:00: the rotation below.
    const noon = await onCallNow(db, org, new Date('2026-12-16T15:00:00Z'))
    expect(noon.get(id as string)?.userId).toBe(users.Ana)
    const night = await onCallNow(db, org, new Date('2026-12-17T02:00:00Z'))
    expect(night.get(id as string)?.userId).toBe(users.Bruno)
  })

  it('a policy keeps only the organization products and groups', async () => {
    const mine = await createProject(db, org, { name: 'Acme Shop' })
    const theirs = await createProject(db, other, { name: 'Elsewhere' })
    const group = await createGroup(db, org, { name: 'Main', projectIds: [mine.id] })
    const id = await savePolicy(db, org, null, {
      name: 'Main products',
      projectIds: [mine.id, theirs.id],
      groupIds: [group?.id ?? ''],
      steps: [{ targets: [{ kind: 'person', id: users.Ana as string }], minutes: 5 }],
      repeat: 1,
      enabled: true,
    })
    const [policy] = await listPolicies(db, org)
    expect(policy?.id).toBe(id)
    expect(policy?.projectIds).toEqual([mine.id])
    expect(policy?.groupIds).toHaveLength(1)
    await deletePolicy(db, org, id as string)
  })

  it('an emergency starts escalating once told, and stops when taken', async () => {
    const project = await createProject(db, org, { name: 'Escalating' })
    const schedule = (await listSchedules(db, org))[0]
    const policyId = await savePolicy(db, org, null, {
      name: 'Everything',
      projectIds: [],
      groupIds: [],
      steps: [{ targets: [{ kind: 'oncall', id: schedule?.id ?? '' }], minutes: 5 }],
      repeat: 0,
      enabled: true,
    })
    const at = new Date('2026-12-16T03:00:00Z')
    const emergency = await openIncident(db, {
      orgId: org,
      projectId: project.id,
      kind: 'monitor_down',
      dedupeKey: `test:oncall:${project.id}`,
      data: { name: 'API' },
      at,
    })
    const signal = await openIncident(db, {
      orgId: org,
      projectId: project.id,
      kind: 'deploy_failed',
      dedupeKey: `test:oncall:signal:${project.id}`,
      data: {},
      at,
    })
    const started = await startEscalation(
      db,
      [emergency, signal].flatMap((i) => (i ? [i] : [])),
      ['new_issue'],
      at,
    )
    expect(started).toBe(1)
    const due = await db.transaction().execute((trx) => claimDueEscalations(trx, at))
    expect(due.map((d) => [d.id, d.escalation_policy_id, d.escalation_step])).toEqual([
      [emergency?.id, policyId, 0],
    ])
    await setEscalation(db, emergency?.id as string, {
      step: 1,
      round: 0,
      at: new Date(+at + 5 * 60_000),
    })
    expect(await db.transaction().execute((trx) => claimDueEscalations(trx, at))).toEqual([])
    await db
      .updateTable('incident')
      .set({ acknowledged_at: at, acknowledged_by: users.Ana as string })
      .where('id', '=', emergency?.id as string)
      .execute()
    const later = new Date(+at + 10 * 60_000)
    expect(await db.transaction().execute((trx) => claimDueEscalations(trx, later))).toEqual([])
  })

  it('knows each person and the organizations they are in', async () => {
    const people = await peopleOf(db, [org])
    expect(people.get(users.Ana as string)).toMatchObject({ name: 'Ana', orgIds: [org] })
    expect(people.has(users.Outsider as string)).toBe(false)
  })

  it('a calendar link opens only while it is the newest and its person is in', async () => {
    const first = await rotateCalendarFeed(db, org, users.Ana as string)
    expect(await findCalendarFeed(db, first)).toEqual({ orgId: org, userId: users.Ana })
    const second = await rotateCalendarFeed(db, org, users.Ana as string)
    expect(await findCalendarFeed(db, first)).toBeNull()
    expect(await findCalendarFeed(db, second)).not.toBeNull()
    const outsider = await rotateCalendarFeed(db, org, users.Outsider as string)
    expect(await findCalendarFeed(db, outsider)).toBeNull()
    await stopCalendarFeed(db, org, users.Ana as string)
    expect(await findCalendarFeed(db, second)).toBeNull()
    expect(await findCalendarFeed(db, 'nope')).toBeNull()
  })

  it('a person opens an incident, and MTTA and MTTR count it', async () => {
    const project = await createProject(db, org, { name: 'By hand' })
    const at = new Date('2026-12-02T12:00:00Z')
    const elsewhere = await openManualIncident(db, {
      orgId: other,
      projectId: project.id,
      userId: users.Ana as string,
      userName: 'Ana',
      title: 'Not mine',
      description: '',
      level: 'emergency',
      take: false,
      at,
    })
    expect(elsewhere).toBeNull()
    const opened = await openManualIncident(db, {
      orgId: org,
      projectId: project.id,
      userId: users.Ana as string,
      userName: 'Ana',
      title: 'Checkout is charging twice',
      description: 'A customer wrote in',
      level: 'emergency',
      take: false,
      at,
    })
    expect(opened).toMatchObject({ kind: 'manual', acknowledged_by: null })
    expect(opened?.data).toMatchObject({ name: 'Checkout is charging twice', by: 'Ana' })
    const events = await db
      .selectFrom('incident_event')
      .select(['kind', 'user_id'])
      .where('incident_id', '=', opened?.id as string)
      .execute()
    expect(events).toEqual([{ kind: 'opened', user_id: users.Ana }])

    const taken = new Date(+at + 6 * 60_000)
    await takeIncidents(db, org, [opened?.id as string], users.Bruno as string, taken)
    await takeIncidents(
      db,
      org,
      [opened?.id as string],
      users.Ana as string,
      new Date(+taken + 1000),
    )
    await db
      .updateTable('incident')
      .set({ resolved_at: new Date(+at + 30 * 60_000) })
      .where('id', '=', opened?.id as string)
      .execute()
    const mine = await openManualIncident(db, {
      orgId: org,
      projectId: project.id,
      userId: users.Bruno as string,
      userName: 'Bruno',
      title: 'Partner API is down',
      description: '',
      level: 'signal',
      take: true,
      at: new Date(+at + 60_000),
    })
    expect(mine).toMatchObject({ level: 'signal', acknowledged_by: users.Bruno })

    const rows = await listResponseRows(
      db,
      org,
      [project.id],
      new Date(+at - 1000),
      new Date(+at + 3_600_000),
    )
    expect(rows.map((r) => r.took_by)).toEqual([users.Bruno, users.Bruno])
    expect(responseStats(rows)).toMatchObject({
      count: 2,
      taken: 2,
      resolved: 1,
      open: 1,
      // 6 minutes and 1 ms (taken right after opening), halved.
      mttaMs: 3 * 60_000 + 1,
      mttrMs: 30 * 60_000,
    })
    expect(await listResponseRows(db, org, [], at, at)).toEqual([])
  })
})
