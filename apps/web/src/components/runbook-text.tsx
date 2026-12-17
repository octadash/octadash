import { Fragment } from 'react'

const URL = /(https?:\/\/[^\s<>"')\]]+)/g

/**
 * A runbook as its author wrote it: lines kept, web addresses made links. No
 * Markdown or HTML, so a runbook can never inject markup into the page.
 */
export function RunbookText({ text }: { text: string }) {
  return (
    <p className="text-sm break-words whitespace-pre-wrap">
      {text.split(URL).map((part, i) =>
        i % 2 === 1 ? (
          <a
            // biome-ignore lint/suspicious/noArrayIndexKey: the text does not reorder
            key={i}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="text-brand underline underline-offset-2"
          >
            {part}
          </a>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the text does not reorder
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </p>
  )
}
