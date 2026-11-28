import { needsSetup } from '@octadash/auth'
import { PlugZapIcon, ShieldAlertIcon } from 'lucide-react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { OauthConsent } from '@/components/oauth-consent'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { services } from '@/server/context'
import { checkAuthorize } from '@/server/oauth'
import { scopeLabels } from '@/server/scope-labels'
import { canManage, getViewer, listMemberships } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('oauth')
  return { title: t('pageTitle') }
}

/** Where the person goes back after approving, in words: a site, this computer or an app. */
function destination(redirectUri: string, t: (key: string, values?: { app: string }) => string) {
  const url = new URL(redirectUri)
  if (url.protocol === 'https:') return url.hostname
  if (url.protocol === 'http:') return t('thisComputer')
  return t('theApp', { app: url.protocol.slice(0, -1) })
}

/**
 * The approval screen of the MCP sign-in: an AI app (Claude, ChatGPT, Cursor)
 * sends the person here with its request. Signed out, they sign in and come
 * back; then they see which app asks, where it sends them back, pick the
 * organization and what the app may touch, and approve. The approved app is
 * listed in Settings > AI apps, where it can be disconnected.
 */
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const raw = await searchParams
  const params = Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]),
  )
  const query = new URLSearchParams(
    Object.entries(params).filter((e): e is [string, string] => typeof e[1] === 'string'),
  ).toString()
  const t = await getTranslations('oauth')

  const check = await checkAuthorize(params)
  if (check.kind === 'redirect') redirect(check.url)
  if (check.kind === 'page')
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="flex items-center gap-2 font-display text-xl font-semibold">
              <ShieldAlertIcon className="size-5 text-destructive" aria-hidden />
              {t('problemTitle')}
            </h1>
          </CardTitle>
          <CardDescription>{t(`problems.${check.reason}`)}</CardDescription>
        </CardHeader>
      </Card>
    )

  const viewer = await getViewer()
  if (!viewer) {
    if (await needsSetup(services().pool)) redirect('/setup')
    redirect(`/sign-in?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`)
  }
  const orgs = (await listMemberships(viewer.user.id)).filter((o) => canManage(o.role))
  const { client, redirectUri } = check.request
  const app = client.name
  const where = destination(redirectUri, t)

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="flex items-center gap-2 font-display text-xl font-semibold">
            <PlugZapIcon className="size-5 text-brand" aria-hidden />
            {t('title', { app })}
          </h1>
        </CardTitle>
        <CardDescription className="flex flex-col gap-2">
          <span>{t('intro', { app })}</span>
          <span>
            {t('backTo', { where })} {t('signedInAs', { email: viewer.user.email })}
          </span>
          <span className="text-warn">{t('onlyIfYou')}</span>
        </CardDescription>
      </CardHeader>
      <CardContent>
        {orgs.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noOrg')}</p>
        ) : (
          <OauthConsent
            query={query}
            orgs={orgs.map(({ id, name }) => ({ id, name }))}
            labels={{
              org: t('org'),
              orgHint: t('orgHint'),
              approve: t('approve'),
              cancel: t('cancel'),
              sending: t('sending'),
              nothing: t('nothing'),
              done: t('done', { where }),
              denied: t('denied', { where }),
              errors: {
                request: t('errors.request'),
                org: t('errors.org'),
                scopes: t('errors.scopes'),
                signIn: t('errors.signIn'),
              },
              scopes: await scopeLabels(),
            }}
          />
        )}
      </CardContent>
    </Card>
  )
}
