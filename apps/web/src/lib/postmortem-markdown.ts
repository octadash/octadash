/**
 * A post-mortem as Markdown, to paste in a wiki, a GitHub issue or a chat.
 * Labels come in the person's language; nothing here reads the database.
 */
export interface PostmortemMarkdownInput {
  title: string
  status: string
  /** "Started: 10:02", already written. */
  facts: string[]
  sections: { heading: string; body: string }[]
  actions: { heading: string; items: { text: string; done: boolean }[] }
  timeline: { heading: string; lines: string[] }
}

/** One line per paragraph, with no heading inside a section's text. */
const body = (text: string) =>
  text
    .trim()
    .split(/\n{2,}/)
    .map((p) => p.trim().replace(/^#+\s*/gm, ''))
    .filter(Boolean)
    .join('\n\n')

export function postmortemMarkdown(input: PostmortemMarkdownInput): string {
  const parts = [`# ${input.title.replace(/\n/g, ' ')}`, `_${input.status}_`]
  if (input.facts.length > 0) parts.push(input.facts.map((f) => `- ${f}`).join('\n'))
  for (const section of input.sections) {
    const text = body(section.body)
    if (text) parts.push(`## ${section.heading}\n\n${text}`)
  }
  if (input.actions.items.length > 0)
    parts.push(
      `## ${input.actions.heading}\n\n${input.actions.items
        .map((a) => `- [${a.done ? 'x' : ' '}] ${a.text.replace(/\n/g, ' ')}`)
        .join('\n')}`,
    )
  if (input.timeline.lines.length > 0)
    parts.push(
      `## ${input.timeline.heading}\n\n${input.timeline.lines.map((l) => `- ${l}`).join('\n')}`,
    )
  return `${parts.join('\n\n')}\n`
}
