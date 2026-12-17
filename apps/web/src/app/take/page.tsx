import { needsSetup } from '@octadash/auth'
import { emergenciesNamed } from '@octadash/db'
import { ShieldAlertIcon, SirenIcon } from 'lucide-react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { takeByLinkAction } from '@/actions/take-link'
import { ActionForm } from '@/components/action-form'
import { FormNotice } from '@/components/form-notice'
import { SubmitButton } from '@/components/submit-button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { titleKind, titleValues } from '@/lib/incident-title'
import { services } from '@/server/context'
import { checkTakeLink } from '@/server/take-link'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('takeLink')
  return { title: t('pageTitle') }
}

/**
 * Where "I'm on it" in an alert e-mail leads. Opening it changes nothing (mail
 * scanners open every link): it lists the emergencies the e-mail was about and
 * waits for the button. Where the organization requires two-step sign-in, the
 * person signs in first and comes back.
 */
export default async function TakePage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string }>
}) {
  const { t: token = '' } = await searchParams
  const t = await getTranslations('takeLink')
  const te = await getTranslations('emergency')
  const { db, pool } = services()
  const checked = await checkTakeLink(token, new Date())

  if ('problem' in checked && checked.problem === 'signIn') {
    if (await needsSetup(pool)) redirect('/setup')
    redirect(`/sign-in?next=${encodeURIComponent(`/take?t=${token}`)}`)
  }
  if ('problem' in checked) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="flex items-center gap-2 font-display text-xl font-semibold">
              <ShieldAlertIcon className="size-5 text-destructive" aria-hidden />
              {t('problemTitle')}
            </h1>
          </CardTitle>
          <CardDescription>{t(`problems.${checked.problem}`)}</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  const { claim } = checked
  const rows = await emergenciesNamed(db, claim.org, claim.incidents)
  const open = rows.filter((r) => !r.resolved_at && r.acknowledged_by !== claim.user)

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="flex items-center gap-2 font-display text-xl font-semibold">
            <SirenIcon className="size-5 text-destructive" aria-hidden />
            {t('title')}
          </h1>
        </CardTitle>
        <CardDescription>{t('intro', { name: checked.member.name })}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {rows.length > 0 && (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {rows.map((row) => {
              const kind = titleKind(row.kind)
              const values = titleValues(row.product, (row.data ?? {}) as Record<string, unknown>)
              return (
                <li key={row.id} className="flex flex-col gap-0.5 px-3 py-2 text-sm">
                  <span className="font-medium">
                    {te(row.resolved_at ? `titlesOver.${kind}` : `titles.${kind}`, values)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {row.resolved_at
                      ? t('stateOver')
                      : row.acknowledged_by === claim.user
                        ? t('stateYours')
                        : row.acknowledged_by
                          ? t('stateTaken', { name: row.taker ?? t('someone') })
                          : t('stateOpen')}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
        {open.length === 0 ? (
          <p className="text-sm text-muted-foreground" role="status">
            {t('nothingLeft')}
          </p>
        ) : (
          <ActionForm action={takeByLinkAction} className="flex flex-col gap-3">
            <input type="hidden" name="token" value={token} />
            <p className="text-sm text-muted-foreground">{t('what')}</p>
            <SubmitButton className="self-start">{t('confirm')}</SubmitButton>
            <FormNotice />
          </ActionForm>
        )}
      </CardContent>
    </Card>
  )
}
