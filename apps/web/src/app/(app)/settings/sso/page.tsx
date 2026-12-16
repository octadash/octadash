import { CircleCheckIcon, ClockIcon, KeyRoundIcon } from 'lucide-react'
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
import { canManage, requireOrg } from '@/server/session'
import { loadSso } from '@/server/sso'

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
  const [{ provider, callbackUrl, saml }, t, tc, tm] = await Promise.all([
    loadSso(org),
    getTranslations('sso'),
    getTranslations('common'),
    getTranslations('members'),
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

      <SettingsCard title={t('howTitle')}>
        <ul className="flex list-disc flex-col gap-1.5 ps-5 text-sm text-muted-foreground">
          <li>{t('how.button')}</li>
          <li>{t('how.new', { role: roles[provider.defaultRole] })}</li>
          <li>{t('how.existing')}</li>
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
