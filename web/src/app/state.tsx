import { createContext, useContext } from 'react'

import type { Service, Session } from '@/api/types'

/** What the whole page knows: the session, the service, and how to refresh it. */
export interface PageState {
  session: Session
  service: Service
  /** The package version this page was loaded with (a newer one means the package was upgraded). */
  loadedVersion: string
  /** Asks the manager again, now. */
  refresh: () => Promise<void>
  /**
   * Follows a start, stop, restart or removal this page asked for: the state
   * is refreshed when it ends, and a failure opens the job's page.
   */
  follow: (jobId: string) => void
}

export const PageContext = createContext<PageState | null>(null)

export function usePage(): PageState {
  const value = useContext(PageContext)
  if (!value) throw new Error('usePage outside the page')
  return value
}
