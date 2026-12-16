'use client'

import { GitBranchIcon, Trash2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { addCodeHostAction, removeCodeHostAction } from '@/actions/security'
import { CODE_HOST_KINDS, CODE_HOST_NAMES, type CodeHostKind } from '@/lib/code-hosts'
import { ActionForm } from './action-form'
import { Field } from './field'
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
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group'

const KINDS = CODE_HOST_KINDS
type Kind = CodeHostKind

const PLACEHOLDERS: Record<Kind, string> = {
  github: 'github_pat_…',
  gitlab: 'glpat-…',
  bitbucket: 'ATATT…',
}

/**
 * "Connect a code host" in Security › Repositories: GitHub, GitLab
 * (gitlab.com or a self-managed one) or Bitbucket, with a token that only
 * reads code, on the repositories the person picks at the host.
 */
export function ConnectCodeHostDialog({ path }: { path: string }) {
  const t = useTranslations('security.repos')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Kind>('github')
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <GitBranchIcon data-icon="inline-start" aria-hidden />
          {t('connect')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('connectTitle')}</DialogTitle>
          <DialogDescription>{t('connectBody')}</DialogDescription>
        </DialogHeader>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={kind}
          aria-label={t('hostLabel')}
          onValueChange={(value) => value && setKind(value as Kind)}
        >
          {KINDS.map((k) => (
            <ToggleGroupItem
              key={k}
              value={k}
              className="px-3 data-[state=on]:bg-secondary data-[state=on]:font-semibold"
            >
              {CODE_HOST_NAMES[k]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <ol
          className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground"
          aria-live="polite"
        >
          <li>{t(`${kind}.step1`)}</li>
          <li>{t(`${kind}.step2`)}</li>
          <li>{t(`${kind}.step3`)}</li>
        </ol>
        <ActionForm key={kind} action={addCodeHostAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="path" value={path} />
          <input type="hidden" name="kind" value={kind} />
          {kind === 'gitlab' && (
            <Field label={t('baseUrl')} hint={t('baseUrlHint')}>
              <Input
                name="baseUrl"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://gitlab.com"
              />
            </Field>
          )}
          <Field label={t('token')} hint={t('tokenHint')}>
            <Input
              name="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              placeholder={PLACEHOLDERS[kind]}
              className="font-mono"
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button variant="outline">{tc('cancel')}</Button>
            </DialogClose>
            <SubmitButton>{t('connectSubmit')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}

/** Removes a code host: its token and its repositories leave; their findings go on the next check. */
export function RemoveCodeHostDialog({
  id,
  name,
  path,
}: {
  id: string
  name: string
  path: string
}) {
  const t = useTranslations('security.repos')
  const tc = useTranslations('common')
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('remove', { name })}
          className="text-muted-foreground hover:text-destructive"
        >
          <Trash2Icon aria-hidden />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('removeTitle', { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('removeBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionForm action={removeCodeHostAction} className="flex flex-col gap-3">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="path" value={path} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogCancel>{tc('cancel')}</AlertDialogCancel>
            <SubmitButton variant="destructive">{t('removeConfirm')}</SubmitButton>
          </div>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
