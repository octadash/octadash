'use client'

import { createContext, type ReactNode, useContext } from 'react'

const CanAct = createContext(true)

/**
 * Whether the signed-in person may act on what happens (take an emergency,
 * resolve an error, save a funnel). A viewer only reads, so the buttons that
 * change something are not shown to them; the server checks it too.
 */
export function CanActProvider({ value, children }: { value: boolean; children: ReactNode }) {
  return <CanAct.Provider value={value}>{children}</CanAct.Provider>
}

export function useCanAct() {
  return useContext(CanAct)
}

/** Shows its children only to people who may act; nothing for a viewer. */
export function ActOnly({ children }: { children: ReactNode }) {
  return useCanAct() ? children : null
}
