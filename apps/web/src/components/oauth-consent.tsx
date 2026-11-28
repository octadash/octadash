'use client'

import {
  cleanScopes,
  isEmptyScopes,
  TOKEN_PRESETS,
  type TokenScopes,
} from '@octadash/db/token-scopes'
import { CheckCircle2Icon, ShieldAlertIcon } from 'lucide-react'
import { useId, useState, useTransition } from 'react'
import { approveAppAction, denyAppAction } from '@/actions/oauth'
import { type ScopeLabels, ScopePicker } from './scope-picker'
import { Button } from './ui/button'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

export interface ConsentLabels {
  org: string
  orgHint: string
  approve: string
  cancel: string
  sending: string
  nothing: string
  done: string
  denied: string
  errors: Record<'request' | 'org' | 'scopes' | 'signIn', string>
  scopes: ScopeLabels
}

/**
 * The approval form: which organization, what the app may touch (Only reading
 * to start), then the browser goes back to the app with the code. An app on
 * this computer or with its own scheme leaves this page open, so it says the
 * person can go back.
 */
export function OauthConsent({
  query,
  orgs,
  labels,
}: {
  /** The authorization request as it came, checked again on approval. */
  query: string
  orgs: { id: string; name: string }[]
  labels: ConsentLabels
}) {
  const uid = useId()
  const [orgId, setOrgId] = useState(orgs[0]?.id ?? '')
  const [scopes, setScopes] = useState<TokenScopes>(cleanScopes(TOKEN_PRESETS.read))
  const [result, setResult] = useState<'done' | 'denied' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const empty = isEmptyScopes(scopes)

  const answer = (kind: 'done' | 'denied', run: () => ReturnType<typeof denyAppAction>) =>
    start(async () => {
      setError(null)
      const reply = await run()
      if ('error' in reply) {
        setError(labels.errors[reply.error])
        return
      }
      setResult(kind)
      window.location.assign(reply.url)
    })

  if (result)
    return (
      <p role="status" className="flex items-center gap-2 text-sm font-medium">
        <CheckCircle2Icon className="size-4 text-ok" aria-hidden />
        {result === 'done' ? labels.done : labels.denied}
      </p>
    )

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (!empty) answer('done', () => approveAppAction(query, orgId, scopes))
      }}
    >
      {orgs.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${uid}-org`} className="text-sm font-medium">
            {labels.org}
          </label>
          <NativeSelect
            id={`${uid}-org`}
            value={orgId}
            aria-describedby={`${uid}-org-hint`}
            onChange={(event) => setOrgId(event.currentTarget.value)}
          >
            {orgs.map((org) => (
              <NativeSelectOption key={org.id} value={org.id}>
                {org.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p id={`${uid}-org-hint`} className="text-xs text-muted-foreground">
            {labels.orgHint}
          </p>
        </div>
      )}
      <ScopePicker scopes={scopes} onChange={setScopes} labels={labels.scopes} collapsed />
      {empty && <p className="text-sm text-warn">{labels.nothing}</p>}
      {error && (
        <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
          <ShieldAlertIcon className="size-4" aria-hidden />
          {error}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => answer('denied', () => denyAppAction(query))}
        >
          {labels.cancel}
        </Button>
        <Button type="submit" disabled={pending || empty}>
          {pending ? labels.sending : labels.approve}
        </Button>
      </div>
    </form>
  )
}
