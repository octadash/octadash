import { type SocialProvider, socialFromEnv, socialProviders } from '@octadash/auth'
import { services } from './context'

/** The sign-in providers this install has keys for (Google, GitHub). */
export function offeredProviders(): SocialProvider[] {
  return socialProviders(socialFromEnv(services().env))
}
