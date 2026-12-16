import { getAuthenticatorName } from '@octadash/auth'
import { listChatLinks } from '@octadash/db'
import { headers } from 'next/headers'
import { getTranslations } from 'next-intl/server'
import { unlinkChatAction } from '@/actions/chat-links'
import { changePasswordAction, renameMeAction } from '@/actions/organization'
import { ActionForm } from '@/components/action-form'
import { Field } from '@/components/field'
import { InfoTip } from '@/components/info-tip'
import { type PasskeyRow, PasskeysCard } from '@/components/passkeys-card'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import { SubmitButton } from '@/components/submit-button'
import { TwoFactorCard } from '@/components/two-factor-card'
import { Input } from '@/components/ui/input'
import { CHAT_NAMES } from '@/server/chat-actions'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'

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

/** Settings › Profile: your name, your email, your password, passkeys, two-step sign-in and chat accounts. */
export default async function ProfilePage() {
  const { user, org } = await requireOrg()
  const t = await getTranslations('settings.profilePage')
  const methods = await signInMethods(user.id)
  const chats = await listChatLinks(services().db, org.id, user.id)
  const passkeys = await myPasskeys(t('passkeyDefaultName'))
  const twoFactorOn = (user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled === true
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <SettingsHeader title={t('title')} intro={t('intro')} />
      <SettingsCard title={t('aboutTitle')}>
        <ActionForm action={renameMeAction} doneMessage={t('saved')}>
          <Field label={t('name')} hint={t('nameHint')}>
            <Input name="name" defaultValue={user.name} autoComplete="name" required />
          </Field>
          <Field label={t('email')} hint={t('emailHint')}>
            <Input value={user.email} readOnly disabled />
          </Field>
          <SubmitButton className="self-start">{t('save')}</SubmitButton>
        </ActionForm>
      </SettingsCard>
      <SettingsCard title={t('passwordTitle')}>
        <ActionForm action={changePasswordAction} doneMessage={t('passwordChanged')}>
          <Field label={t('current')}>
            <Input name="current" type="password" autoComplete="current-password" required />
          </Field>
          <Field label={t('next')} hint={t('nextHint')}>
            <Input
              name="next"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
            />
          </Field>
          <SubmitButton className="self-start">{t('change')}</SubmitButton>
        </ActionForm>
      </SettingsCard>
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
      <SettingsCard
        title={t('chatsTitle')}
        info={
          <InfoTip label={t('chatsInfoLabel')} title={t('chatsTitle')}>
            {t('chatsInfo')}
          </InfoTip>
        }
      >
        {chats.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('chatsEmpty')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {chats.map((link) => {
              const chat = CHAT_NAMES[link.integration] ?? link.integration
              return (
                <li key={link.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="font-medium">{chat}</span>
                    <span className="text-muted-foreground"> · {link.external_name}</span>
                  </span>
                  <ActionForm action={unlinkChatAction} className="flex">
                    <input type="hidden" name="id" value={link.id} />
                    <SubmitButton
                      variant="ghost"
                      size="sm"
                      aria-label={t('unlinkLabel', { chat, name: link.external_name })}
                    >
                      {t('unlink')}
                    </SubmitButton>
                  </ActionForm>
                </li>
              )
            })}
          </ul>
        )}
      </SettingsCard>
    </div>
  )
}
