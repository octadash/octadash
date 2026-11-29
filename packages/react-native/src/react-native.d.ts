/**
 * The few parts of React Native this package uses. The app brings React
 * Native itself (a peer dependency); this keeps the package's own build and
 * tests free of it. Not published: the app's own types win there.
 */
declare module 'react-native' {
  export const Platform: {
    OS: string
    Version: string | number
    isPad?: boolean
    constants?: Record<string, unknown>
  }
  export const Dimensions: {
    get(dim: 'screen' | 'window'): { width: number; height: number }
  }
  export const AppState: {
    currentState?: string | null
    addEventListener(type: 'change', listener: (state: string) => void): { remove(): void }
  }
}
