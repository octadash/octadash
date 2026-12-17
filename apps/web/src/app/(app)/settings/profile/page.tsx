import { listChatLinks } from '@octadash/db'
import { headers } from 'next/headers'
import { getTranslations } from 'next-intl/server'
import { unlinkChatAction } from '@/actions/chat-links'
import { changePasswordAction, renameMeAction } from '@/actions/organization'
import { ActionForm } from '@/components/action-form'
import { Field } from '@/components/field'
import { InfoTip } from '@/components/info-tip'
import { SessionsCard } from '@/components/sessions-card'
import { SettingsCard, SettingsHeader } from '@/components/settings-page'
import { SignInSecurity } from '@/components/sign-in-security'
import { SubmitButton } from '@/components/submit-button'
import { Input } from '@/components/ui/input'
import { sessionRows } from '@/lib/sessions'
import { CHAT_NAMES } from '@/server/chat-actions'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'

/** Settings › Profile: your name, your email, your password, passkeys, two-step sign-in, chat accounts and where you are signed in. */
export default async function ProfilePage() {
  const { user, org, session } = await requireOrg()
  const t = await getTranslations('settings.profilePage')
  const chats = await listChatLinks(services().db, org.id, user.id)
  const sessions = sessionRows(
    await services().auth.api.listSessions({ headers: await headers() }),
    session.id,
  )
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
      <SignInSecurity userId={user.id} twoFactorOn={twoFactorOn} />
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
      <SettingsCard
        title={t('sessions.title')}
        info={
          <InfoTip label={t('sessions.infoLabel')} title={t('sessions.title')}>
            {t('sessions.info')}
          </InfoTip>
        }
      >
        <SessionsCard sessions={sessions} />
      </SettingsCard>
    </div>
  )
}
