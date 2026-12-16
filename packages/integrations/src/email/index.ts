import { postmark } from './postmark'
import { resend } from './resend'
import { ses } from './ses'
import type { EmailProvider } from './types'

export { POSTMARK_USER } from './postmark'
export {
  ACCESS_TAG_PATTERN,
  EmailHookBodyError,
  isAccessEmail,
  maskPersonal as maskEmailText,
  PROBLEM_TYPES as EMAIL_PROBLEM_TYPES,
  recipientOf,
} from './shared'
export * from './types'
export { postmark as postmarkEmail, resend as resendEmail, ses as sesEmail }

/** Providers that tell Octadash what happened to each e-mail, by webhook. */
export const EMAIL_PROVIDERS: EmailProvider[] = [resend, postmark, ses]

export function emailProvider(id: string): EmailProvider | undefined {
  return EMAIL_PROVIDERS.find((p) => p.id === id)
}
