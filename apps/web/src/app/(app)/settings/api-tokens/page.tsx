import { allows, listApiTokens, presetOf, TOKEN_RESOURCES, type TokenScopes } from '@octadash/db'
import { BotIcon, KeyRoundIcon } from 'lucide-react'
import type { Metadata } from 'next'
import { getFormatter, getTranslations } from 'next-intl/server'
import { NewApiToken, RevokeApiToken } from '@/components/api-tokens'
import { McpConnect } from '@/components/mcp-connect'
import { SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { services } from '@/server/context'
import { scopeLabels } from '@/server/scope-labels'
import { requireManager } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('apiTokens')
  return { title: t('title') }
}

/**
 * AI apps of the organization: how to connect one with the MCP address alone
 * (the app signs in and the person approves it), the apps and manual tokens
 * that can use Octadash, each one disconnected here, and the manual token for
 * scripts and CI as the advanced way.
 */
export default async function ApiTokensPage() {
  const { org } = await requireManager()
  const { db, env } = services()
  const [tokens, t, tc, format] = await Promise.all([
    listApiTokens(db, org.id),
    getTranslations('apiTokens'),
    getTranslations('common'),
    getFormatter(),
  ])
  const accessLabel = (scopes: TokenScopes) => {
    const preset = presetOf(scopes)
    return preset ? t(`presets.${preset}`) : t('customBadge')
  }
  const writes = (scopes: TokenScopes) => TOKEN_RESOURCES.filter((r) => allows(scopes, r, 'write'))
  const mcpUrl = `${env.OCTADASH_URL.replace(/\/+$/, '')}/api/mcp`

  const newToken = (
    <NewApiToken
      labels={{
        title: t('newTitle'),
        intro: t('newIntro'),
        name: t('name'),
        nameHint: t('nameHint'),
        namePlaceholder: t('namePlaceholder'),
        scopes: await scopeLabels(),
        create: t('create'),
        nothing: t('nothing'),
        once: t('once'),
        token: t('tokenLabel'),
        header: t('header'),
        headerNote: t('headerNote', { url: mcpUrl }),
        copy: t('connect.copy'),
        copied: t('connect.copied'),
        cancel: tc('cancel'),
        done: t('done'),
      }}
    />
  )

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader title={t('title')} intro={t('intro')} />

      <section
        aria-labelledby="connect-title"
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
      >
        <h2 id="connect-title" className="flex items-center gap-2 font-semibold">
          <BotIcon className="size-4 text-brand" aria-hidden />
          {t('connectTitle')}
        </h2>
        <McpConnect mcpUrl={mcpUrl} />
      </section>

      {tokens.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BotIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <section
          aria-labelledby="tokens-count"
          className="flex flex-col rounded-xl border border-border bg-card"
        >
          <h2 id="tokens-count" className="border-b border-border px-4 py-3 text-sm font-semibold">
            {t('count', { count: tokens.filter((x) => !x.revoked_at).length })}
          </h2>
          <ul className="divide-y divide-border">
            {tokens.map((token) => {
              const app = token.client_id !== null
              return (
                <li
                  key={token.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
                >
                  <div className="flex min-w-48 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {app ? (
                        <BotIcon className="size-4 text-muted-foreground" aria-hidden />
                      ) : (
                        <KeyRoundIcon className="size-4 text-muted-foreground" aria-hidden />
                      )}
                      {token.name}
                      {!app && (
                        <code className="text-xs text-muted-foreground">{token.prefix}…</code>
                      )}
                      <Badge variant="outline">{app ? t('kindApp') : t('kindToken')}</Badge>
                      <Badge variant="secondary">{accessLabel(token.scopes)}</Badge>
                      {token.revoked_at && (
                        <Badge variant="outline">{app ? t('disconnected') : t('revoked')}</Badge>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t(app ? 'metaApp' : 'meta', {
                        created: format.dateTime(token.created_at, { dateStyle: 'medium' }),
                        by: token.created_by_name ?? '–',
                      })}
                      {' · '}
                      {token.last_used_at
                        ? t('used', { when: format.relativeTime(token.last_used_at) })
                        : t('neverUsed')}
                    </span>
                    {writes(token.scopes).length > 0 && (
                      <span className="text-xs text-muted-foreground">
                        {t('writes', {
                          items: format.list(
                            writes(token.scopes).map((r) =>
                              token.scopes.delete.includes(r)
                                ? t('withDelete', { item: t(`resources.${r}`) })
                                : t(`resources.${r}`),
                            ),
                            { type: 'conjunction' },
                          ),
                        })}
                      </span>
                    )}
                  </div>
                  {!token.revoked_at && (
                    <RevokeApiToken
                      id={token.id}
                      labels={
                        app
                          ? {
                              trigger: t('disconnect'),
                              title: t('disconnectTitle', { name: token.name }),
                              body: t('disconnectBody'),
                              cancel: tc('cancel'),
                            }
                          : {
                              trigger: t('revoke'),
                              title: t('revokeTitle', { name: token.name }),
                              body: t('revokeBody'),
                              cancel: tc('cancel'),
                            }
                      }
                    />
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <section aria-labelledby="advanced-title" className="flex flex-col gap-3">
        <h2 id="advanced-title" className="flex items-center gap-2 text-sm font-semibold">
          <KeyRoundIcon className="size-4 text-muted-foreground" aria-hidden />
          {t('advancedTitle')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('advancedBody')}</p>
        <div>{newToken}</div>
      </section>
    </div>
  )
}
