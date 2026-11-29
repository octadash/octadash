/**
 * The React Native and Expo client (@octadash/react-native), the same in
 * Set up Traffic, Errors and Product usage: one install feeds the three.
 */

export const REACT_NATIVE_INSTALL =
  'npx expo install @octadash/react-native @react-native-async-storage/async-storage expo-application'

/** The client file: the key, the ingest, the storage and the app's version. */
export function reactNativeClient(ingestUrl: string, publicKey: string) {
  return `import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Application from 'expo-application'
import { Octadash } from '@octadash/react-native'

export const octadash = new Octadash({
  key: '${publicKey}',
  host: '${ingestUrl.replace(/\/+$/, '')}',
  storage: AsyncStorage,
  appVersion: Application.nativeApplicationVersion,
  appBuild: Application.nativeBuildVersion,
  appId: Application.applicationId,
})`
}

/** Screens as views, with Expo Router (React Navigation in the docs). */
export const REACT_NATIVE_SCREENS = `// app/_layout.tsx
import { usePathname } from 'expo-router'
import { useEffect } from 'react'
import { octadash } from '../octadash'

const pathname = usePathname()
useEffect(() => octadash.screen(pathname), [pathname])`
