/** The code hosts Security › Repositories connects to, and their names (the same in every language). */
export const CODE_HOST_KINDS = ['github', 'gitlab', 'bitbucket'] as const
export type CodeHostKind = (typeof CODE_HOST_KINDS)[number]

export const CODE_HOST_NAMES: Record<CodeHostKind, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
}
