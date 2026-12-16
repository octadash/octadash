# @octadash/react-native

Send screens, events and errors from a React Native or Expo app to
[Octadash](https://octadash.com). No native code: works in Expo Go, development
builds and bare React Native 0.70 or newer.

```sh
npx expo install @octadash/react-native @react-native-async-storage/async-storage expo-application
```

```ts
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Application from 'expo-application'
import { Octadash } from '@octadash/react-native'

export const octadash = new Octadash({
  key: process.env.EXPO_PUBLIC_OCTADASH_KEY, // the source's key, from Set up in the panel
  host: 'https://ingest.example.com', // your Octadash ingest
  storage: AsyncStorage, // keeps the queue and the install id between launches
  appVersion: Application.nativeApplicationVersion,
  appBuild: Application.nativeBuildVersion,
  appId: Application.applicationId,
})

// Traffic: each screen is a view (Expo Router: usePathname, React Navigation: getCurrentRoute)
octadash.screen('Home')

// Product usage
octadash.track('item_saved', { properties: { kind: 'video' } })
octadash.identify(user.id) // at login; octadash.reset() at logout

// Errors: uncaught errors are sent by themselves
octadash.captureException(err, { tags: { screen: 'Upload' } })
// Breadcrumbs: screens and events go with the next error by themselves; add your own
octadash.addBreadcrumb({ category: 'upload', message: 'picked 3 photos' })
```

- Events go in batches; offline, they wait in `storage` and go when the network
  comes back, also after the app was closed.
- Sessions end after 30 minutes in the background.
- `$app_installed`, `$app_updated`, `$app_opened` and `$app_backgrounded` come
  by themselves (`captureLifecycle: false` turns them off).
- Without a key every call does nothing.

Docs: https://docs.octadash.com/send-data/react-native

MIT license.
