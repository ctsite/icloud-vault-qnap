import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

/** A static placeholder block while content loads (no shimmer: motion only answers people). */
export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return <div aria-hidden="true" className={cn('rounded-md bg-muted', className)} {...props} />
}
