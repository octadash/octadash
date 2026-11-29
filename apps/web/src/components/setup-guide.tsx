import { ExternalLinkIcon } from 'lucide-react'
import { Button } from './ui/button'

/**
 * Where to make something in a provider's own dashboard: a button that opens
 * the exact page in a new tab, and the few steps to follow there.
 */
export function SetupGuide({
  url,
  steps,
  open,
  title,
}: {
  url: string
  /** In the viewer's language. */
  steps: string[]
  /** "Open Asaas", as the button says. */
  open: string
  /** Read by screen readers before the steps. */
  title: string
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm">
      <ol aria-label={title} className="flex list-decimal flex-col gap-1.5 pl-5">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <Button asChild variant="outline" size="sm" className="self-start">
        <a href={url} target="_blank" rel="noopener noreferrer">
          {open}
          <ExternalLinkIcon aria-hidden data-icon="inline-end" />
        </a>
      </Button>
    </div>
  )
}
