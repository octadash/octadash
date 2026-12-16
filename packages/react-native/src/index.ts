/**
 * @octadash/react-native: Traffic, Product usage and Errors from a React
 * Native or Expo app to Octadash, with no native code.
 *
 *   import AsyncStorage from '@react-native-async-storage/async-storage'
 *   import { Octadash } from '@octadash/react-native'
 *
 *   export const octadash = new Octadash({ key: 'pk_...', host: 'https://ingest.example.com', storage: AsyncStorage })
 *   octadash.screen('Home')
 *   octadash.track('item_saved', { properties: { kind: 'video' } })
 *   octadash.identify(user.id)
 */
import { AppState, Dimensions, Platform } from 'react-native'
import { type DeviceInfo, OctadashClient, type OctadashOptions, type Runtime } from './client'

export type {
  Breadcrumb,
  CaptureOptions,
  CostOptions,
  DeviceInfo,
  OctadashOptions,
  OctadashStorage,
  OctadashSurvey,
  Runtime,
  TrackOptions,
} from './client'
export { OctadashClient, randomId, surveyPageMatches, VERSION } from './client'
export { bundlePath, debugIdsOf, parseStack } from './stack'

type Handler = (error: unknown, isFatal?: boolean) => void
interface Globals {
  __DEV__?: boolean
  ErrorUtils?: { getGlobalHandler(): Handler | undefined; setGlobalHandler(h: Handler): void }
  HermesInternal?: {
    enablePromiseRejectionTracker?(options: {
      allRejections: boolean
      onUnhandled(id: number, error: unknown): void
      onHandled?(id: number): void
    }): void
  }
  _sentryDebugIds?: unknown
}

const g = globalThis as Globals

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

/** What React Native says about the device. */
export function reactNativeDevice(): DeviceInfo {
  const c = Platform.constants ?? {}
  const screen = Dimensions.get('screen')
  const shortest = Math.min(screen.width, screen.height)
  let locale = ''
  let timeZone = ''
  try {
    const options = Intl.DateTimeFormat().resolvedOptions()
    locale = options.locale
    timeZone = options.timeZone
  } catch {
    // An engine without Intl.
  }
  const base = {
    screenWidth: Math.round(screen.width),
    screenHeight: Math.round(screen.height),
    locale,
    timeZone,
  }
  if (Platform.OS === 'ios') {
    const idiom = text(c.interfaceIdiom)
    return {
      ...base,
      os: 'iOS',
      osVersion: text(c.osVersion) || text(Platform.Version),
      deviceType: Platform.isPad || idiom === 'pad' ? 'tablet' : 'mobile',
      manufacturer: 'Apple',
    }
  }
  if (Platform.OS === 'android') {
    return {
      ...base,
      os: 'Android',
      osVersion: text(c.Release) || text(Platform.Version),
      // Android's own rule: 600 dp on the shortest side is a tablet.
      deviceType: shortest >= 600 ? 'tablet' : 'mobile',
      model: text(c.Model),
      manufacturer: text(c.Manufacturer) || text(c.Brand),
    }
  }
  return { ...base, os: Platform.OS, osVersion: text(Platform.Version), deviceType: '' }
}

/** React Native's app state, global error handler and Hermes promise tracker. */
export const reactNativeRuntime: Runtime = {
  device: reactNativeDevice,
  onAppState(listener) {
    AppState.addEventListener('change', (state) => {
      if (state === 'active') listener(true)
      else if (state === 'background') listener(false)
    })
  },
  onUncaught(report) {
    const utils = g.ErrorUtils
    if (utils) {
      const previous = utils.getGlobalHandler()
      utils.setGlobalHandler((error, isFatal) => {
        const done = report(error, Boolean(isFatal))
        // A fatal error ends the app: send or store it first, at most 2 seconds.
        if (isFatal) void done.finally(() => previous?.(error, isFatal))
        else previous?.(error, isFatal)
      })
    }
    // In a dev build React Native's own tracker shows rejections on screen; keep it.
    if (!g.__DEV__ && g.HermesInternal?.enablePromiseRejectionTracker) {
      g.HermesInternal.enablePromiseRejectionTracker({
        allRejections: true,
        onUnhandled: (_id, error) => {
          void report(error, false)
        },
      })
    }
  },
  debugIds: () => g._sentryDebugIds,
  isDev: Boolean(g.__DEV__),
}

/** The client for a React Native or Expo app. */
export class Octadash extends OctadashClient {
  constructor(options: OctadashOptions) {
    super(options, reactNativeRuntime)
  }
}
