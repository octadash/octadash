import type { ReactNode } from 'react'
import { LocaleSwitcher } from '@/components/locale-switcher'
import { Logo } from '@/components/logo'

export const dynamic = 'force-dynamic'

/** Where a chat sends a person to link their account: outside the panel's menus. */
export default function ChatLinkLayout({ children }: { children: ReactNode }) {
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
