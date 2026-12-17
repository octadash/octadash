import { listGroups, listProjects } from '@octadash/db'
import { CircleCheckIcon, ClockIcon, KeyRoundIcon, PlusIcon } from 'lucide-react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { CopyField } from '@/components/copy-field'
import { InfoTip } from '@/components/info-tip'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import {
  DeleteSsoDialog,
  SsoDialog,
  type SsoDialogLabels,
  VerifySsoButton,
} from '@/components/sso-forms'
import {
  DeleteSsoGroupRule,
  ScimTokenDialog,
  SsoGroupRuleDialog,
  SsoGroupSettingsDialog,
  StopScimToken,
} from '@/components/sso-groups'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { accessLabels, choiceOf, seesText } from '@/server/access-text'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { loadSso, loadSsoGroups } from '@/server/sso'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('sso')
  return { title: t('title') }
}

/**
 * Settings › Single sign-on (owners and admins): the organization's identity
 * provider (OpenID Connect or SAML), the DNS record that proves its email domains and
 * how people then sign in.
 */
export default async function SsoPage() {
  const { org } = await requireOrg()
  const locale = await getLocale()
  if (!canManage(org.role)) redirect('/settings/general')
  const { db } = services()
  const [
    { provider, callbackUrl, saml },
    { groups, scim, scimUrl },
    t,
    tc,
    tm,
    access,
    products,
    productGroups,
  ] = await Promise.all([
    loadSso(org),
    loadSsoGroups(org.id),
    getTranslations('sso'),
    getTranslations('common'),
    getTranslations('members'),
    accessLabels(),
    listProjects(db, org.id),
    listGroups(db, org.id),
  ])
  const roles = { viewer: tm('roleViewer'), member: tm('roleMember'), admin: tm('roleAdmin') }
  const labels: SsoDialogLabels = {
    title: provider ? t('editTitle') : t('setUpTitle'),
    intro: t('dialogIntro'),
    protocol: t('protocol'),
    protocolInfo: { label: t('protocolInfoLabel'), body: t('protocolInfo') },
    protocols: { oidc: t('protocols.oidc'), saml: t('protocols.saml') },
    samlIntro: t('samlIntro'),
    acs: t('acs'),
    acsHint: t('acsHint'),
    entityId: t('entityId'),
    entityIdHint: t('entityIdHint'),
    spMetadata: t('spMetadata'),
    spMetadataHint: t('spMetadataHint'),
    metadataUrl: t('metadataUrl'),
    metadataUrlHint: t('metadataUrlHint'),
    metadataXml: t('metadataXml'),
    metadataXmlHint: t('metadataXmlHint'),
    metadataFile: t('metadataFile'),
    callback: t('callback'),
    callbackHint: t('callbackHint'),
    issuer: t('issuer'),
    issuerHint: t('issuerHint'),
    issuerInfo: { label: t('issuerInfoLabel'), body: t('issuerInfo') },
    clientId: t('clientId'),
    clientSecret: t('clientSecret'),
    clientSecretKeep: t('clientSecretKeep'),
    domains: t('domains'),
    domainsHint: t('domainsHint'),
    domainsInfo: { label: t('domainsInfoLabel'), body: t('domainsInfo') },
    role: t('role'),
    roleInfo: { label: t('roleInfoLabel'), body: t('roleInfo') },
    roles,
    save: t('save'),
    cancel: tc('cancel'),
    copy: tc('copy'),
    copied: tc('copied'),
  }

  if (!provider) {
    return (
      <div className="flex max-w-3xl flex-col gap-6">
        <SettingsHeader title={t('title')} intro={t('intro', { org: org.name })} />
        <Empty className="rounded-xl border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <KeyRoundIcon />
            </EmptyMedia>
            <EmptyTitle>{t('emptyTitle')}</EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <ol className="flex list-decimal flex-col gap-1 ps-5 text-start text-sm text-muted-foreground">
              <li>{t('steps.app')}</li>
              <li>{t('steps.form')}</li>
              <li>{t('steps.dns')}</li>
            </ol>
            <SsoDialog
              trigger={<Button>{t('setUp')}</Button>}
              callbackUrl={callbackUrl}
              saml={saml}
              labels={labels}
            />
          </EmptyContent>
        </Empty>
      </div>
    )
  }

  const productChoices = products.map((p) => ({ id: p.id, name: p.name }))
  const groupChoices = productGroups.map((g) => ({
    id: g.id,
    name: g.name,
    count: g.project_ids.length,
  }))
  const productNames = new Map([
    ...products.map((p) => [p.id, p.name] as const),
    ...productGroups.map((g) => [g.id, g.name] as const),
  ])
  const ruleLabels = {
    title: t('groups.ruleTitle'),
    intro: t('groups.ruleIntro'),
    group: t('groups.group'),
    groupHint: t('groups.groupHint'),
    role: t('role'),
    roles,
    adminSeesAll: t('groups.adminSeesAll'),
    save: t('save'),
    cancel: tc('cancel'),
    access,
  }
  const dateStyle = { day: 'numeric', month: 'short', year: 'numeric' } as const
  const timeStyle = { ...dateStyle, hour: '2-digit', minute: '2-digit' } as const

  const expires = provider.saml?.certificateExpires
    ? new Date(provider.saml.certificateExpires)
    : null
  // A certificate that ends within 30 days, or ended: sign-ins stop then.
  const certificateSoon = expires ? expires.getTime() - Date.now() < 30 * 86_400_000 : false
  const certificateText = expires
    ? t('certificateUntil', {
        date: expires.toLocaleDateString(locale, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }),
      })
    : t('certificateUnknown')

  const status = provider.verified ? (
    <Badge variant="outline" className="gap-1">
      <CircleCheckIcon className="size-3.5 text-ok" aria-hidden />
      {t('statusOn')}
    </Badge>
  ) : (
    <Badge variant="outline" className="gap-1">
      <ClockIcon className="size-3.5 text-warn" aria-hidden />
      {t('statusWaiting')}
    </Badge>
  )

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader
        title={t('title')}
        intro={t('intro', { org: org.name })}
        action={
          <SsoDialog
            trigger={<Button variant="outline">{t('edit')}</Button>}
            callbackUrl={callbackUrl}
            saml={saml}
            values={{
              protocol: provider.protocol,
              issuer: provider.issuer,
              clientId: provider.clientId,
              metadataUrl: provider.saml?.metadataUrl ?? '',
              domains: provider.domains.join(', '),
              defaultRole: provider.defaultRole,
            }}
            labels={labels}
          />
        }
      />

      <SettingsCard title={t('providerTitle')}>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[max-content_1fr]">
          <dt className="text-muted-foreground">{t('state')}</dt>
          <dd>{status}</dd>
          <dt className="text-muted-foreground">{t('protocol')}</dt>
          <dd>{t(`protocols.${provider.protocol}`)}</dd>
          <dt className="text-muted-foreground">
            {provider.protocol === 'saml' ? t('idpEntityId') : t('issuer')}
          </dt>
          <dd className="font-mono text-xs break-all">{provider.issuer}</dd>
          {provider.saml ? (
            <>
              <dt className="text-muted-foreground">{t('ssoUrl')}</dt>
              <dd className="font-mono text-xs break-all">{provider.saml.ssoUrl}</dd>
              <dt className="text-muted-foreground">{t('certificate')}</dt>
              <dd>
                {certificateText}
                {certificateSoon && (
                  <span className="mt-1 block text-xs text-warn">{t('certificateSoon')}</span>
                )}
              </dd>
            </>
          ) : (
            <>
              <dt className="text-muted-foreground">{t('clientId')}</dt>
              <dd className="font-mono text-xs break-all">{provider.clientId}</dd>
            </>
          )}
          <dt className="text-muted-foreground">{t('domains')}</dt>
          <dd>{provider.domains.join(', ')}</dd>
          <dt className="text-muted-foreground">{t('role')}</dt>
          <dd>{roles[provider.defaultRole]}</dd>
          {provider.protocol === 'saml' ? (
            <>
              <dt className="text-muted-foreground">{t('acs')}</dt>
              <dd className="font-mono text-xs break-all">{saml.acsUrl}</dd>
              <dt className="text-muted-foreground">{t('entityId')}</dt>
              <dd className="font-mono text-xs break-all">{saml.entityId}</dd>
            </>
          ) : (
            <>
              <dt className="text-muted-foreground">{t('callback')}</dt>
              <dd className="font-mono text-xs break-all">{callbackUrl}</dd>
            </>
          )}
        </dl>
      </SettingsCard>

      {!provider.verified && (
        <SettingsCard
          title={t('dnsTitle')}
          info={
            <InfoTip label={t('dnsInfoLabel')}>
              <p>{t('dnsInfo')}</p>
            </InfoTip>
          }
        >
          <p className="text-sm text-muted-foreground">
            {t('dnsBody', { count: provider.domains.length })}
          </p>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t('dnsType')}</span>
            <span className="font-mono text-xs">TXT</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">
              {t('dnsName', { count: provider.record.names.length })}
            </span>
            {provider.record.names.map((name) => (
              <CopyField
                key={name}
                value={name}
                label={t('dnsName', { count: 1 })}
                copyLabel={tc('copy')}
                copiedLabel={tc('copied')}
              />
            ))}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t('dnsValue')}</span>
            <CopyField
              value={provider.record.value}
              label={t('dnsValue')}
              copyLabel={tc('copy')}
              copiedLabel={tc('copied')}
            />
          </div>
          <VerifySsoButton label={t('check')} />
        </SettingsCard>
      )}

      <SettingsCard
        title={t('groups.title')}
        info={
          <InfoTip label={t('groups.infoLabel')}>
            <p>{t('groups.info')}</p>
          </InfoTip>
        }
      >
        <p className="text-sm text-muted-foreground">{t('groups.intro')}</p>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          <dt className="text-muted-foreground">{t('groups.claim')}</dt>
          <dd className={groups.claim ? 'font-mono text-xs' : undefined}>
            {groups.claim || t('groups.notRead')}
          </dd>
          <dt className="text-muted-foreground">{t('groups.required')}</dt>
          <dd>{groups.required ? t('groups.requiredYes') : t('groups.requiredNo')}</dd>
        </dl>
        {groups.rules.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('groups.empty')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {groups.rules.map((rule) => (
              <li
                key={rule.group}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="font-medium break-all">{rule.group}</span>
                  <span className="text-xs text-muted-foreground">
                    {roles[rule.role]} ·{' '}
                    {seesText(
                      rule.role,
                      rule.access,
                      productNames,
                      access.areaNames,
                      tm('access.everyProduct'),
                      tm('access.nothing'),
                      null,
                    )}
                  </span>
                </div>
                <div className="flex gap-1">
                  <SsoGroupRuleDialog
                    trigger={
                      <Button variant="ghost" size="sm">
                        {t('groups.edit')}
                        <span className="sr-only"> {rule.group}</span>
                      </Button>
                    }
                    value={{ group: rule.group, role: rule.role, access: choiceOf(rule.access) }}
                    products={productChoices}
                    groups={groupChoices}
                    labels={ruleLabels}
                  />
                  <DeleteSsoGroupRule
                    group={rule.group}
                    labels={{
                      trigger: t('groups.remove'),
                      title: t('groups.removeTitle', { group: rule.group }),
                      body: t('groups.removeBody'),
                      cancel: tc('cancel'),
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <SsoGroupRuleDialog
            trigger={
              <Button variant="outline">
                <PlusIcon data-icon="inline-start" aria-hidden />
                {t('groups.add')}
              </Button>
            }
            products={productChoices}
            groups={groupChoices}
            labels={ruleLabels}
          />
          <SsoGroupSettingsDialog
            values={{ claim: groups.claim, required: groups.required }}
            labels={{
              trigger: t('groups.settings'),
              title: t('groups.settingsTitle'),
              intro: t('groups.settingsIntro'),
              claim: t('groups.claim'),
              claimHint: t('groups.claimHint'),
              claimInfo: { label: t('groups.claimInfoLabel'), body: t('groups.claimInfo') },
              required: t('groups.requiredLabel'),
              requiredHint: t('groups.requiredHint'),
              save: t('save'),
              cancel: tc('cancel'),
            }}
          />
        </div>
      </SettingsCard>

      <SettingsCard
        title={t('scim.title')}
        info={
          <InfoTip label={t('scim.infoLabel')}>
            <p>{t('scim.info')}</p>
          </InfoTip>
        }
      >
        <p className="text-sm text-muted-foreground">{t('scim.intro')}</p>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{t('scim.url')}</span>
          <CopyField
            value={scimUrl}
            label={t('scim.url')}
            copyLabel={tc('copy')}
            copiedLabel={tc('copied')}
          />
        </div>
        {scim ? (
          <p className="text-sm">
            {t('scim.tokenState', {
              hint: scim.hint,
              created: scim.createdAt.toLocaleDateString(locale, dateStyle),
            })}{' '}
            <span className="text-muted-foreground">
              {scim.lastUsedAt
                ? t('scim.lastUsed', { date: scim.lastUsedAt.toLocaleString(locale, timeStyle) })
                : t('scim.neverUsed')}
            </span>
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {provider.verified ? t('scim.none') : t('scim.needsSso')}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <ScimTokenDialog
            url={scimUrl}
            disabled={!provider.verified}
            labels={{
              trigger: scim ? t('scim.newToken') : t('scim.create'),
              title: scim ? t('scim.newToken') : t('scim.create'),
              intro: t('scim.dialogIntro'),
              replaces: scim ? t('scim.replaces') : null,
              create: scim ? t('scim.newToken') : t('scim.create'),
              once: t('scim.once'),
              token: t('scim.token'),
              url: t('scim.url'),
              done: t('scim.done'),
              cancel: tc('cancel'),
              copy: tc('copy'),
              copied: tc('copied'),
            }}
          />
          {scim && (
            <StopScimToken
              labels={{
                trigger: t('scim.stop'),
                title: t('scim.stopTitle'),
                body: t('scim.stopBody'),
                cancel: tc('cancel'),
              }}
            />
          )}
        </div>
      </SettingsCard>

      <SettingsCard title={t('howTitle')}>
        <ul className="flex list-disc flex-col gap-1.5 ps-5 text-sm text-muted-foreground">
          <li>{t('how.button')}</li>
          <li>{t('how.new', { role: roles[provider.defaultRole] })}</li>
          <li>{t('how.existing')}</li>
          {groups.claim && groups.rules.length > 0 && <li>{t('how.groups')}</li>}
          <li>{t('how.secondStep')}</li>
        </ul>
      </SettingsCard>

      <SettingsCard title={t('offTitle')} tone="danger">
        <p className="text-sm text-muted-foreground">{t('offBody')}</p>
        <DeleteSsoDialog
          labels={{
            trigger: t('off'),
            title: t('offConfirm'),
            body: t('offBody'),
            cancel: tc('cancel'),
          }}
        />
      </SettingsCard>
    </div>
  )
}
