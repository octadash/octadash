'use client'

import { ArrowDownIcon, ArrowUpIcon, LayoutGridIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState, useTransition } from 'react'
import { saveOverviewCardsAction } from '@/actions/overview-cards'
import { OVERVIEW_CARDS, type OverviewCard } from '@/lib/overview-cards'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'
import { Label } from './ui/label'

/**
 * "Customize" on the Overview, a group and a product page: which number cards
 * show at the top and in what order. The choice is the signed-in person's own
 * and holds on every page; others keep theirs.
 */
export function OverviewCardsDialog({
  choice,
  available,
}: {
  /** What the person chose, in order; null: every card. */
  choice: OverviewCard[] | null
  /** Cards with numbers on this page: the others have no product using their area here. */
  available: OverviewCard[]
}) {
  const t = useTranslations('overviewCards')
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<OverviewCard[]>(choice ?? [...OVERVIEW_CARDS])
  const [pending, startTransition] = useTransition()
  const [announce, setAnnounce] = useState('')

  const reset = () => setChosen(choice ?? [...OVERVIEW_CARDS])
  const rest = OVERVIEW_CARDS.filter((c) => !chosen.includes(c))
  const rows = [...chosen, ...rest]

  const toggle = (card: OverviewCard, on: boolean) =>
    setChosen((list) =>
      on ? [...list, card] : list.length > 1 ? list.filter((c) => c !== card) : list,
    )
  const move = (card: OverviewCard, by: -1 | 1) => {
    const from = chosen.indexOf(card)
    const to = from + by
    if (from < 0 || to < 0 || to >= chosen.length) return
    const next = [...chosen]
    next.splice(from, 1)
    next.splice(to, 0, card)
    setChosen(next)
    setAnnounce(t('moved', { card: t(`names.${card}`), position: to + 1, count: next.length }))
  }
  const save = (cards: OverviewCard[] | null) =>
    startTransition(async () => {
      await saveOverviewCardsAction(cards)
      setOpen(false)
    })
  const all =
    chosen.length === OVERVIEW_CARDS.length && chosen.every((c, i) => c === OVERVIEW_CARDS[i])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) reset()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <LayoutGridIcon data-icon="inline-start" aria-hidden />
          {t('open')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('body')}</DialogDescription>
        </DialogHeader>

        <fieldset className="flex flex-col gap-1">
          <legend className="sr-only">{t('title')}</legend>
          <p className="pb-2 text-xs text-muted-foreground tabular-nums">
            {t('count', { count: chosen.length, total: OVERVIEW_CARDS.length })}
          </p>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {rows.map((card) => {
              const index = chosen.indexOf(card)
              const on = index >= 0
              const name = t(`names.${card}`)
              return (
                <li key={card} className="flex items-center gap-3 px-3 py-2">
                  <Label className="flex min-w-0 flex-1 items-center gap-2 font-normal">
                    <Checkbox
                      checked={on}
                      disabled={on && chosen.length === 1}
                      onCheckedChange={(value) => toggle(card, value === true)}
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{name}</span>
                      {!available.includes(card) && (
                        <span className="text-xs text-muted-foreground">
                          {t(
                            card === 'ai'
                              ? 'notHereAi'
                              : card === 'mrr' || card === 'churn'
                                ? 'notHereSubscriptions'
                                : 'notHere',
                          )}
                        </span>
                      )}
                    </span>
                  </Label>
                  {on && (
                    <span className="flex shrink-0 gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={index === 0}
                        aria-label={t('up', { card: name })}
                        onClick={() => move(card, -1)}
                      >
                        <ArrowUpIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={index === chosen.length - 1}
                        aria-label={t('down', { card: name })}
                        onClick={() => move(card, 1)}
                      >
                        <ArrowDownIcon aria-hidden />
                      </Button>
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
          <p aria-live="polite" className="sr-only">
            {announce}
          </p>
        </fieldset>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <Button
            type="button"
            variant="ghost"
            disabled={pending || (choice === null && all)}
            onClick={() => save(null)}
          >
            {t('reset')}
          </Button>
          <span className="flex gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t('cancel')}
              </Button>
            </DialogClose>
            <Button type="button" disabled={pending} onClick={() => save(all ? null : chosen)}>
              {t('save')}
            </Button>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
