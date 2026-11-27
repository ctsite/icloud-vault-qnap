import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

/**
 * Buttons: 40 high (sm 32, lg 48), round (v3). One primary button per
 * screen; a button says what happens when pressed, and a flow keeps the same
 * name throughout. Hover only changes the colour, in 140 ms.
 */
export const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-full border border-transparent bg-transparent',
    'transition-[background-color,filter] duration-140 ease-[var(--ease-out)] motion-reduce:transition-none',
    'h-10 px-4 text-[14px] leading-none font-semibold whitespace-nowrap select-none',
    'disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45',
    '[&_svg:not([data-size])]:size-[18px]',
  ],
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground hover:not-disabled:bg-primary-hover',
        secondary: 'border-input bg-card text-foreground hover:not-disabled:bg-muted',
        ghost: 'text-foreground hover:not-disabled:bg-muted',
        soft: 'bg-muted text-foreground hover:not-disabled:bg-muted-2',
        danger: 'bg-destructive text-destructive-foreground hover:not-disabled:brightness-[0.92]',
        'danger-ghost': 'text-st-err hover:not-disabled:bg-st-err-bg',
        link: 'h-auto rounded-none px-0 font-medium text-primary underline-offset-[3px] hover:underline',
        glass: 'border-white/12 bg-[rgba(20,24,25,0.55)] text-[#f2f4f4] backdrop-blur-[10px]',
      },
      size: {
        // Small buttons grow to the 44 px touch target on phones, also when
        // their word is short (two CJK characters are narrower on Linux).
        sm: 'h-8 gap-1.5 px-3 text-[13px] max-md:h-11 max-md:min-w-11',
        // Phones: every button is a 44 px touch target.
        default: 'max-md:h-11 max-md:min-w-11',
        lg: 'h-12 px-5 text-[16px]',
        icon: 'w-10 px-0 max-md:size-11',
        'icon-sm': 'h-8 w-8 px-0 max-md:size-11',
        'icon-lg': 'h-12 w-12 px-0',
        /** A 44 × 44 touch target, for phone headers and icon-only actions. */
        touch: 'size-11 px-0',
      },
      block: { true: 'w-full' },
    },
    defaultVariants: { variant: 'secondary', size: 'default' },
  },
)

export interface ButtonProps extends ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  /** Renders the child element (a link) with button styles. */
  asChild?: boolean
}

export function Button({
  className,
  variant,
  size,
  block,
  asChild = false,
  type,
  ...props
}: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size, block }), className)
  if (asChild) return <Slot.Root className={classes} {...props} />
  return <button type={type ?? 'button'} className={classes} {...props} />
}
