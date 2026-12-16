'use client'

import { type ReactNode, useState } from 'react'
import { deleteSsoAction, saveSsoAction, verifySsoAction } from '@/actions/sso'
import { ActionForm } from './action-form'
import { CopyField } from './copy-field'
import { Field } from './field'
import { FormNotice } from './form-notice'
import { SubmitButton } from './submit-button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog'
import { Button } from './ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'
import { Input } from './ui/input'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Textarea } from './ui/textarea'

type Info = { label: string; title?: string; body: string }

export interface SsoDialogLabels {
  title: string
  intro: string
  protocol: string
  protocolInfo: Info
  protocols: { oidc: string; saml: string }
  samlIntro: string
  acs: string
  acsHint: string
  entityId: string
  entityIdHint: string
  spMetadata: string
  spMetadataHint: string
  metadataUrl: string
  metadataUrlHint: string
  metadataXml: string
  metadataXmlHint: string
  metadataFile: string
  callback: string
  callbackHint: string
  issuer: string
  issuerHint: string
  issuerInfo: Info
  clientId: string
  clientSecret: string
  clientSecretKeep: string
  domains: string
  domainsHint: string
  domainsInfo: Info
  role: string
  roleInfo: Info
  roles: { viewer: string; member: string; admin: string }
  save: string
  cancel: string
  copy: string
  copied: string
}

/** One address to give the identity provider, with a copy button. */
function GiveField({
  label,
  hint,
  value,
  labels,
}: {
  label: string
  hint: string
  value: string
  labels: { copy: string; copied: string }
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm leading-none font-medium">{label}</span>
      <CopyField value={value} label={label} copyLabel={labels.copy} copiedLabel={labels.copied} />
      <span className="text-xs text-muted-foreground">{hint}</span>
    </div>
  )
}

/**
 * Sets up or changes the organization's identity provider, in a dialog. What
 * to give the provider comes first: it asks for it before it shows what to
 * fill in here (OpenID: client ID and secret; SAML: its metadata).
 */
export function SsoDialog({
  trigger,
  callbackUrl,
  saml,
  values,
  labels,
}: {
  trigger: ReactNode
  callbackUrl: string
  saml: { entityId: string; acsUrl: string; metadataUrl: string }
  values?: {
    protocol: 'oidc' | 'saml'
    issuer: string
    clientId: string
    metadataUrl: string
    domains: string
    defaultRole: string
  }
  labels: SsoDialogLabels
}) {
  const [open, setOpen] = useState(false)
  const [protocol, setProtocol] = useState<'oidc' | 'saml'>(values?.protocol ?? 'oidc')
  const [xml, setXml] = useState('')
  const editing = values?.protocol === protocol
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>
            {protocol === 'saml' ? labels.samlIntro : labels.intro}
          </DialogDescription>
        </DialogHeader>
        <ActionForm
          action={saveSsoAction}
          onDone={() => setOpen(false)}
          className="flex min-w-0 flex-col gap-4"
        >
          <Field label={labels.protocol} info={labels.protocolInfo}>
            <NativeSelect
              name="protocol"
              value={protocol}
              onChange={(e) => setProtocol(e.target.value === 'saml' ? 'saml' : 'oidc')}
            >
              <NativeSelectOption value="oidc">{labels.protocols.oidc}</NativeSelectOption>
              <NativeSelectOption value="saml">{labels.protocols.saml}</NativeSelectOption>
            </NativeSelect>
          </Field>
          {protocol === 'oidc' ? (
            <>
              <GiveField
                label={labels.callback}
                hint={labels.callbackHint}
                value={callbackUrl}
                labels={labels}
              />
              <Field label={labels.issuer} hint={labels.issuerHint} info={labels.issuerInfo}>
                <Input
                  name="issuer"
                  type="url"
                  required
                  defaultValue={values?.protocol === 'oidc' ? values.issuer : undefined}
                  placeholder="https://login.example.com"
                  autoComplete="off"
                />
              </Field>
              <Field label={labels.clientId}>
                <Input
                  name="clientId"
                  required
                  defaultValue={values?.protocol === 'oidc' ? values.clientId : undefined}
                  autoComplete="off"
                />
              </Field>
              <Field
                label={labels.clientSecret}
                hint={editing ? labels.clientSecretKeep : undefined}
              >
                <Input name="clientSecret" type="password" required={!editing} autoComplete="off" />
              </Field>
            </>
          ) : (
            <>
              <GiveField
                label={labels.acs}
                hint={labels.acsHint}
                value={saml.acsUrl}
                labels={labels}
              />
              <GiveField
                label={labels.entityId}
                hint={labels.entityIdHint}
                value={saml.entityId}
                labels={labels}
              />
              <GiveField
                label={labels.spMetadata}
                hint={labels.spMetadataHint}
                value={saml.metadataUrl}
                labels={labels}
              />
              <Field label={labels.metadataUrl} hint={labels.metadataUrlHint}>
                <Input
                  name="metadataUrl"
                  type="url"
                  defaultValue={values?.protocol === 'saml' ? values.metadataUrl : undefined}
                  placeholder="https://login.example.com/app/saml/metadata"
                  autoComplete="off"
                />
              </Field>
              <Field label={labels.metadataXml} hint={labels.metadataXmlHint}>
                <Textarea
                  name="metadataXml"
                  value={xml}
                  onChange={(e) => setXml(e.target.value)}
                  rows={4}
                  spellCheck={false}
                  className="max-h-40 font-mono text-xs wrap-anywhere"
                  placeholder="<EntityDescriptor …>"
                />
              </Field>
              <Field label={labels.metadataFile}>
                <Input
                  type="file"
                  accept=".xml,application/xml,text/xml,application/samlmetadata+xml"
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    if (file && file.size <= 200_000) setXml(await file.text())
                  }}
                />
              </Field>
            </>
          )}
          <Field label={labels.domains} hint={labels.domainsHint} info={labels.domainsInfo}>
            <Input
              name="domains"
              required
              defaultValue={values?.domains}
              placeholder="example.com"
              autoComplete="off"
            />
          </Field>
          <Field label={labels.role} info={labels.roleInfo}>
            <NativeSelect name="defaultRole" defaultValue={values?.defaultRole ?? 'member'}>
              <NativeSelectOption value="viewer">{labels.roles.viewer}</NativeSelectOption>
              <NativeSelectOption value="member">{labels.roles.member}</NativeSelectOption>
              <NativeSelectOption value="admin">{labels.roles.admin}</NativeSelectOption>
            </NativeSelect>
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {labels.cancel}
              </Button>
            </DialogClose>
            <SubmitButton>{labels.save}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** "Check DNS": looks for the TXT record now and says what it found. */
export function VerifySsoButton({ label }: { label: string }) {
  return (
    <ActionForm action={verifySsoAction} className="flex flex-wrap items-center gap-3">
      <SubmitButton>{label}</SubmitButton>
      <FormNotice />
    </ActionForm>
  )
}

export function DeleteSsoDialog({
  labels,
}: {
  labels: { trigger: string; title: string; body: string; cancel: string }
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="self-start text-muted-foreground hover:text-destructive">
          {labels.trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.title}</AlertDialogTitle>
          <AlertDialogDescription>{labels.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={deleteSsoAction} className="flex flex-col gap-3">
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <SubmitButton variant="destructive">{labels.trigger}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
