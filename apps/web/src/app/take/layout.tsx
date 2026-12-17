import type { ReactNode } from 'react'
import { LocaleSwitcher } from '@/components/locale-switcher'
import { Logo } from '@/components/logo'

export const dynamic = 'force-dynamic'

/** Where an alert e-mail's "I'm on it" leads: outside the panel's menus. */
export default function TakeLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col justify-center gap-8 px-4 py-12">
      <div className="flex items-center gap-3">
        <Logo size={32} />
        <span className="font-display text-2xl font-semibold tracking-tight">Octadash</span>
        <div className="ml-auto">
          <LocaleSwitcher />
        </div>
      </div>
      {children}
    </main>
  )
}
