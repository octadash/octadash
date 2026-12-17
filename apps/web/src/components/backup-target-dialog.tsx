'use client'

import { HardDriveUploadIcon, SendIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { saveBackupTargetAction } from '@/actions/backups'
import { ActionForm } from './action-form'
import { Field } from './field'
import { FormNotice } from './form-notice'
import { SubmitButton } from './submit-button'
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

/**
 * Settings › File storage › Backups: the bucket backups go to (Cloudflare R2,
 * Amazon S3, Backblaze B2 or another S3-compatible one), tried before it is
 * saved. The secret key is never shown again: blank keeps the saved one.
 * Remove goes back to the server's OCTADASH_BACKUP_* settings.
 */
export function BackupTargetDialog({
  target,
}: {
  target: {
    endpoint: string
    bucket: string
    region: string
    prefix: string
    accessKeyId: string
  } | null
}) {
  const t = useTranslations('storage.backups.target')
  const [open, setOpen] = useState(false)
  const info = (key: 'endpoint' | 'bucket' | 'region' | 'prefix' | 'keys', title: string) => ({
    label: t('infoLabel', { field: title }),
    title,
    body: t(`info.${key}`),
  })
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={target ? 'outline' : 'default'} size="sm">
          <HardDriveUploadIcon />
          {target ? t('change') : t('choose')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <ActionForm
          action={saveBackupTargetAction}
          onDone={() => setOpen(false)}
          className="flex flex-col gap-4"
        >
          <Field
            label={t('fields.endpoint')}
            hint={t('hints.endpoint')}
            info={info('endpoint', t('fields.endpoint'))}
          >
            <Input
              name="endpoint"
              type="url"
              required
              autoComplete="off"
              placeholder="https://<account_id>.r2.cloudflarestorage.com"
              defaultValue={target?.endpoint ?? ''}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('fields.bucket')} info={info('bucket', t('fields.bucket'))}>
              <Input
                name="bucket"
                required
                autoComplete="off"
                placeholder="octadash-backups"
                defaultValue={target?.bucket ?? ''}
              />
            </Field>
            <Field
              label={t('fields.region')}
              hint={t('hints.region')}
              info={info('region', t('fields.region'))}
            >
              <Input
                name="region"
                autoComplete="off"
                placeholder="auto"
                defaultValue={target?.region ?? 'auto'}
              />
            </Field>
          </div>
          <Field
            label={t('fields.prefix')}
            hint={t('hints.prefix')}
            info={info('prefix', t('fields.prefix'))}
          >
            <Input
              name="prefix"
              autoComplete="off"
              placeholder="backups/"
              defaultValue={target?.prefix ?? 'backups/'}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('fields.accessKeyId')} info={info('keys', t('fields.accessKeyId'))}>
              <Input
                name="accessKeyId"
                required
                autoComplete="off"
                defaultValue={target?.accessKeyId ?? ''}
              />
            </Field>
            <Field
              label={t('fields.secretAccessKey')}
              hint={target ? t('hints.secretSaved') : t('hints.secret')}
            >
              <Input
                name="secretAccessKey"
                type="password"
                required={!target}
                autoComplete="new-password"
                placeholder={target ? '••••••••' : ''}
              />
            </Field>
          </div>

          <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center">
            <SubmitButton variant="outline" name="intent" value="test">
              <SendIcon />
              {t('test')}
            </SubmitButton>
            <div className="min-w-0 flex-1">
              <FormNotice />
            </div>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {target ? (
              <SubmitButton variant="ghost" name="intent" value="remove" className="sm:mr-auto">
                {t('remove')}
              </SubmitButton>
            ) : (
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {t('cancel')}
                </Button>
              </DialogClose>
            )}
            <SubmitButton name="intent" value="save">
              {t('save')}
            </SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
