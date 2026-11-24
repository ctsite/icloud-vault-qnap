import { useEffect, useSyncExternalStore, type ReactNode } from 'react'

import { CheckIcon } from '@/components/icons/icons'

/**
 * Toasts report the result of an action: inverted colours, the result on the
 * left. Errors are never toasts; they stay where they happened. Announced
 * politely; each goes after 5 seconds.
 */
export interface ToastOptions {
  title: ReactNode
  /** Milliseconds; default 5 s. */
  duration?: number
}

interface ToastItem extends ToastOptions {
  id: number
}

let items: ToastItem[] = []
let nextId = 1
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function toast(options: ToastOptions): number {
  const id = nextId++
  items = [...items, { ...options, id }]
  emit()
  return id
}

function dismiss(id: number) {
  items = items.filter((item) => item.id !== id)
  emit()
}

function useToasts(): ToastItem[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => items,
    () => items,
  )
}

function ToastView({ item }: { item: ToastItem }) {
  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(item.id), item.duration ?? 5000)
    return () => window.clearTimeout(timer)
  }, [item])
  return (
    <li className="pointer-events-auto flex items-center gap-3 rounded-xl bg-foreground py-3 pr-3.5 pl-4 text-[14px] leading-5 text-background shadow-e3">
      <CheckIcon className="shrink-0" />
      <span className="min-w-0 flex-1">{item.title}</span>
    </li>
  )
}

export function Toaster({ label }: { label: string }) {
  const toasts = useToasts()
  return (
    <section aria-label={label} className="pointer-events-none fixed inset-x-4 bottom-6 z-[60]">
      <div role="status" aria-live="polite">
        <ol className="m-0 flex list-none flex-col items-center gap-2 p-0">
          {toasts.map((item) => (
            <ToastView key={item.id} item={item} />
          ))}
        </ol>
      </div>
    </section>
  )
}
