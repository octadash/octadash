'use client'

import { PROXY_WAYS, proxySnippet } from '@octadash/snippets'
import { GlobeLockIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { browserAddressAction } from '@/actions/sources'
import { ActionForm } from './action-form'
import { CodeTabs } from './code-tabs'
import { Field } from './field'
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
 * "Use your own address" on Sources: how to point a subdomain or a path of
 * the product at the ingest, and the address to save. Saving loads the
 * script through it first.
 */
export function BrowserAddressDialog({
  slug,
  ingestUrl,
  current,
}: {
  slug: string
  ingestUrl: string
  current: string | null
}) {
  const t = useTranslations('productSettings.sourcesPage.browser')
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  const tabs = PROXY_WAYS.map((way) => {
    const snippet = proxySnippet(way, ingestUrl)
    return { id: way, label: t(`ways.${way}`), file: snippet.file, code: snippet.code }
  })
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <GlobeLockIcon data-icon="inline-start" aria-hidden />
          {current ? t('change') : t('setUp')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('dialogTitle')}</DialogTitle>
          <DialogDescription>{t('dialogBody')}</DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-medium">{t('step1')}</h3>
          <CodeTabs tabs={tabs} label={t('waysLabel')} copy={tc('copy')} copied={tc('copied')} />
          <p className="text-xs text-muted-foreground">{t('forwarded')}</p>
        </div>
        <ActionForm action={browserAddressAction} onDone={() => setOpen(false)}>
          <input type="hidden" name="slug" value={slug} />
          <Field label={t('step2')} hint={t('addressHint')}>
            <Input
              name="address"
              type="url"
              inputMode="url"
              defaultValue={current ?? ''}
              placeholder="https://e.example.com"
              required
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {current && (
              <SubmitButton variant="ghost" name="clear" value="1" className="sm:mr-auto">
                {t('remove')}
              </SubmitButton>
            )}
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton>{t('save')}</SubmitButton>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  )
}
