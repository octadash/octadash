import { listOrgApps } from '@octadash/db'
import { appStoreConnect } from '@octadash/integrations'
import { SmartphoneIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { StoreConnectDialog, type StoreConnectLabels } from '@/components/store-connect-dialog'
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
import { storeConnections } from '@/server/stores'

/** The labels and guide of Connect App Store Connect and Change key, in the viewer's language. */
export async function storeConnectProps(change = false) {
  const [t, tc, locale] = await Promise.all([
    getTranslations('stores'),
    getTranslations('common'),
    getLocale(),
  ])
  const lang = locale === 'pt-BR' ? 'pt-BR' : 'en'
  const labels: StoreConnectLabels = {
    button: change ? t('changeKey') : t('connect.button'),
    title: change ? t('changeKeyTitle') : t('connect.title'),
    body: change ? t('changeKeyBody') : t('connect.body'),
    guideTitle: t('connect.guideTitle'),
    guideOpen: t('connect.guideOpen'),
    issuer: t('connect.issuer'),
    issuerHint: t('connect.issuerHint'),
    keyId: t('connect.keyId'),
    keyIdHint: t('connect.keyIdHint'),
    file: t('connect.file'),
    fileHint: t('connect.fileHint'),
    keyInfoLabel: t('connect.keyInfoLabel'),
    keyInfo: appStoreConnect.keyHelp[lang],
    name: t('connect.name'),
    nameHint: t('connect.nameHint'),
    submit: change ? t('changeKeySubmit') : t('connect.submit'),
    cancel: tc('cancel'),
  }
  return {
    labels,
    steps: appStoreConnect.keyGuide.steps.map((s) => s[lang]),
    guideUrl: appStoreConnect.keyGuide.url,
  }
}

/**
 * Settings › Integrations, "App stores": each App Store Connect account, how
 * it reads, its apps and how many have a product, and Connect App Store Connect.
 */
export async function StoreConnections({ orgId, manager }: { orgId: string; manager: boolean }) {
  const { db } = services()
  const [t, format, connections, apps, connect] = await Promise.all([
    getTranslations('stores'),
    getFormatter(),
    storeConnections(orgId),
    listOrgApps(db, orgId),
    storeConnectProps(),
  ])
  const now = new Date()
  const rows = connections.map((c) => {
    const mine = apps.filter((a) => a.connectionId === c.id && !a.goneAt)
    const owned = mine.filter((a) => a.projectId)
    return {
      id: c.id,
      name: c.name,
      keyId: c.key_hint,
      failing: c.status === 'failing',
      state:
        c.status === 'failing'
          ? t('failing')
          : c.synced_at
            ? t('read', { time: format.relativeTime(c.synced_at, now) })
            : t('importing'),
      apps: t('appsCount', {
        count: mine.length,
        owned: owned.length,
        products: new Set(owned.map((a) => a.projectId)).size,
      }),
    }
  })
  return (
    <section className="flex flex-col gap-3" aria-labelledby="stores-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 id="stores-title" className="font-display text-lg font-semibold">
            {t('sectionTitle')}
          </h2>
          <p className="inline-flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
            {t('sectionIntro')}
            <InfoTip label={t('infoLabel')} title={t('sectionTitle')}>
              {t('pageInfo')}
            </InfoTip>
          </p>
        </div>
        {manager && (
          <StoreConnectDialog {...connect} variant={rows.length > 0 ? 'outline' : 'default'} />
        )}
      </div>
      {rows.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
          <SmartphoneIcon aria-hidden className="size-4 shrink-0" />
          {t('sectionEmpty')}
        </p>
      ) : (
        <div className="rounded-xl border border-border bg-card">
          <Table scrollLabel={t('sectionTitle')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.account')}</TableHead>
                <TableHead>{t('columns.state')}</TableHead>
                <TableHead>{t('columns.apps')}</TableHead>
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
                    <Badge variant="secondary" className="ml-2 font-mono">
                      {r.keyId}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">
                    <span className={r.failing ? 'font-medium text-error' : undefined}>
                      {r.state}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm whitespace-normal">{r.apps}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
