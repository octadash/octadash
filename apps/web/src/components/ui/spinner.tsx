import { cn } from 'cn'
import { Loader2Icon } from 'lucide-react'

/** shadcn/ui Spinner. Decorative here: the screen's status line says what loads. */
function Spinner({ className, ...props }: React.ComponentProps<'svg'>) {
  return (
    <Loader2Icon
      data-slot="spinner"
      aria-hidden
      className={cn('size-4 animate-spin', className)}
      {...props}
    />
  )
}

export { Spinner }
