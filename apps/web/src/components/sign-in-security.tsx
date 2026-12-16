import { getAuthenticatorName } from '@octadash/auth'
import { headers } from 'next/headers'
import { getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { type PasskeyRow, PasskeysCard } from '@/components/passkeys-card'
import { SettingsCard } from '@/components/settings-page'
import { TwoFactorCard } from '@/components/two-factor-card'
import { services } from '@/server/context'

const PROVIDER_NAMES: Record<string, string> = { google: 'Google', github: 'GitHub' }

/** How this person signs in: with a password, and with which providers. */
async function signInMethods(userId: string) {
  // auth_account belongs to Better Auth and is not in the Kysely schema.
  const { rows } = await services().pool.query<{ providerId: string }>(
    'select "providerId" from auth_account where "userId" = $1',
    [userId],
  )
  const ids = rows.map((row) => row.providerId)
  return {
    password: ids.includes('credential'),
    providers: ids.filter((id) => id !== 'credential').map((id) => PROVIDER_NAMES[id] ?? id),
  }
}

/** Your passkeys, newest first. */
async function myPasskeys(fallbackName: string): Promise<PasskeyRow[]> {
  const list = await services().auth.api.listPasskeys({ headers: await headers() })
  return list
    .map((passkey) => {
      const keeper = getAuthenticatorName(passkey.aaguid ?? undefined)
      return {
        id: passkey.id,
        name: passkey.name || keeper || fallbackName,
        keeper: passkey.name ? keeper : undefined,
        createdAt: new Date(passkey.createdAt ?? Date.now()).toISOString(),
      }
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/**
 * Passkeys and two-step sign-in: on Settings › Profile, and alone on the
 * screen when the organization requires two-step sign-in and it is still off.
 */
export async function SignInSecurity({
  userId,
  twoFactorOn,
}: {
  userId: string
  twoFactorOn: boolean
}) {
  const t = await getTranslations('settings.profilePage')
  const methods = await signInMethods(userId)
  const passkeys = await myPasskeys(t('passkeyDefaultName'))
  return (
    <>
      <SettingsCard
        title={t('passkeysTitle')}
        info={
          <InfoTip label={t('passkeysInfoLabel')} title={t('passkeysTitle')}>
            {t('passkeysInfo')}
          </InfoTip>
        }
      >
        <PasskeysCard passkeys={passkeys} />
      </SettingsCard>
      <SettingsCard
        title={t('twoFactorTitle')}
        info={
          <InfoTip label={t('twoFactorInfoLabel')} title={t('twoFactorTitle')}>
            {t('twoFactorInfo')}
          </InfoTip>
        }
      >
        {methods.password ? (
          <TwoFactorCard
            enabled={twoFactorOn}
            labels={{
              on: t('twoFactorOn'),
              off: t('twoFactorOff'),
              onText: t('twoFactorOnText'),
              offText: t('twoFactorOffText'),
              turnOn: t('turnOn'),
              turnOff: t('turnOff'),
              newCodes: t('newCodes'),
              password: t('passwordCheck'),
              passwordHint: t('passwordCheckHint'),
              next: t('nextStep'),
              cancel: t('cancel'),
              done: t('done'),
              scanTitle: t('scanTitle'),
              scanText: t('scanText'),
              qrAlt: t('qrAlt'),
              secret: t('secret'),
              codesTitle: t('codesTitle'),
              codesText: t('codesText'),
              code: t('confirmCode'),
              codeHint: t('confirmCodeHint'),
              confirm: t('confirm'),
              turnOffTitle: t('turnOffTitle'),
              turnOffText: t('turnOffText'),
              newCodesTitle: t('newCodesTitle'),
              newCodesText: t('newCodesText'),
              copy: t('copy'),
              copied: t('copied'),
            }}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            {t('twoFactorSocialOnly', { providers: methods.providers.join(', ') })}
          </p>
        )}
      </SettingsCard>
    </>
  )
}
