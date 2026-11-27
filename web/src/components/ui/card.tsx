import type { HTMLAttributes } from 'react'

import { cn } from '@/lib/utils'

export interface CardProps extends HTMLAttributes<HTMLElement> {
  /** The element: a region of the page is a section, a list of steps an ol. */
  as?: 'div' | 'section' | 'ol' | 'form'
  /** Forms only: the page checks the fields itself. */
  noValidate?: boolean
}

/** A surface with a 1 px border and no shadow; only floating things have shadows. */
export function Card({ as: Tag = 'div', className, ...props }: CardProps) {
  return <Tag className={cn('rounded-2xl border border-border bg-card', className)} {...props} />
}
