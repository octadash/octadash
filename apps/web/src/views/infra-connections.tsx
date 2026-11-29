import { listConnections, listOrgInfra } from '@octadash/db'
import { infraPlatform } from '@octadash/integrations'
import { ServerIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { InfoTip } from '@/components/info-tip'
import { InfraConnectDialog } from '@/components/infra-connect-dialog'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'

/**
 * Settings › Integrations, "Servers and containers": each hosting platform
 * connection (Coolify), how it reads and what it runs, and Connect Coolify.
 */
export async function InfraConnections({ orgId, manager }: { orgId: string; manager: boolean }) {
  const { db } = services()
  const [ti, tc, format, locale, connections, infra] = await Promise.all([
    getTranslations('infra'),
    getTranslations('common'),
    getFormatter(),
    getLocale(),
    listConnections(db, orgId),
    listOrgInfra(db, orgId),
  ])
  const now = new Date()
  const servers: ServerRow[] = connections.flatMap((c) => {
    const platform = infraPlatform(c.integration)
    if (!platform) return []
    const mine = infra.filter((r) => r.connectionId === c.id)
    const owned = mine.filter((r) => r.projectId).length
    const served = new Set(mine.map((r) => r.projectId).filter(Boolean))
    return [
      {
        id: c.id,
        name: c.name,
        platform: platform.name,
        failing: c.status === 'failing',
        state:
          c.status === 'failing'
            ? ti('failing')
            : c.synced_at
              ? ti('read', { time: format.relativeTime(c.synced_at, now) })
              : ti('importing'),
        resources: ti('resourcesCount', { count: mine.length, owned, products: served.size }),
      },
    ]
  })
  return (
    <InfraSection
      rows={servers}
      manager={manager}
      labels={{
        title: ti('sectionTitle'),
        intro: ti('sectionIntro'),
        infoLabel: ti('infoLabel'),
        info: ti('pageInfo'),
        empty: ti('sectionEmpty'),
        columns: {
          account: ti('columns.connection'),
          state: ti('columns.state'),
          resources: ti('columns.resources'),
        },
      }}
      dialog={
        <InfraConnectDialog
          labels={{
            button: ti('connect.button'),
            title: ti('connect.title'),
            body: ti('connect.body'),
            url: ti('connect.url'),
            urlHint: ti('connect.urlHint'),
            name: ti('connect.name'),
            nameHint: ti('connect.nameHint'),
            key: ti('connect.key'),
            keyInfoLabel: ti('connect.keyInfoLabel'),
            keyInfo: infraPlatform('coolify')?.keyHelp[locale === 'pt-BR' ? 'pt-BR' : 'en'] ?? '',
            submit: ti('connect.submit'),
            cancel: tc('cancel'),
          }}
          variant={servers.length > 0 ? 'outline' : 'default'}
        />
      }
    />
  )
}

interface ServerRow {
  id: string
  name: string
  platform: string
  state: string
  resources: string
  failing: boolean
}

/** Hosting platforms (Coolify): each connection, how it reads and what it runs. */
function InfraSection({
  rows,
  manager,
  labels,
  dialog,
}: {
  rows: ServerRow[]
  manager: boolean
  labels: {
    title: string
    intro: string
    infoLabel: string
    info: string
    empty: string
    columns: { account: string; state: string; resources: string }
  }
  dialog: ReactNode
}) {
  return (
    <section className="flex flex-col gap-3" aria-labelledby="infra-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 id="infra-title" className="font-display text-lg font-semibold">
            {labels.title}
          </h2>
          <p className="inline-flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
            {labels.intro}
            <InfoTip label={labels.infoLabel} title={labels.title}>
              {labels.info}
            </InfoTip>
          </p>
        </div>
        {manager && dialog}
      </div>
      {rows.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
          <ServerIcon aria-hidden className="size-4 shrink-0" />
          {labels.empty}
        </p>
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{labels.columns.account}</TableHead>
                <TableHead>{labels.columns.state}</TableHead>
                <TableHead>{labels.columns.resources}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Link
                      href={`/settings/integrations/${r.id}`}
                      className="font-medium text-brand underline-offset-4 hover:underline"
                    >
                      {r.name}
                    </Link>
                    <Badge variant="secondary" className="ml-2">
                      {r.platform}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">
                    <span className={r.failing ? 'font-medium text-error' : undefined}>
                      {r.state}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm">{r.resources}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
