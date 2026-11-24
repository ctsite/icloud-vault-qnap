import type { ComponentProps } from 'react'

import { ChevronDownIcon } from '@/components/icons/icons'
import { useFieldControl } from '@/components/ui/field'
import { cn } from '@/lib/utils'

export const selectTriggerClass = cn(
  'w-full appearance-none border border-input bg-card pr-9 pl-3 text-left text-foreground',
  'h-12 rounded-[10px] text-[16px] font-medium md:h-10 md:rounded-lg md:text-[14px]',
  'disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-st-err-dot',
)

export interface SelectOption {
  value: string
  label: string
}

export interface SelectProps extends Omit<ComponentProps<'select'>, 'onChange' | 'children'> {
  options: readonly SelectOption[]
  onValueChange: (value: string) => void
}

/**
 * A choice from a list: the browser's own select (its list is native on
 * phones and needs no positioning code), drawn like the other controls.
 */
export function Select({ options, onValueChange, className, ...rest }: SelectProps) {
  const field = useFieldControl()
  return (
    <span className={cn('relative inline-flex min-w-0', className)}>
      <select
        {...field}
        {...rest}
        onChange={(event) => onValueChange(event.target.value)}
        className={selectTriggerClass}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon
        size={16}
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground"
      />
    </span>
  )
}
