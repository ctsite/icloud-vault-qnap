import { useEffect, useState } from 'react'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Updates } from '@/api/types'

/** How old GitHub's last answer may be when the install wizard opens before it asks again. */
export const freshFor = 10 * 60_000

/** How long the wizard waits for GitHub before it shows the version it has. */
export const checkLimit = 15_000

/** Whether the wizard asks GitHub before it shows what an install pulls: never asked, failed, or old. */
export function shouldCheck(updates: Pick<Updates, 'checkedAt' | 'error'>, now: number): boolean {
  if (!updates.checkedAt || updates.error) return true
  return now - Date.parse(updates.checkedAt) >= freshFor
}

/**
 * Asks GitHub for the newest release when the wizard opens (what an install
 * pulls is chosen from its answer), and says whether the wizard still waits
 * for it: at most `checkLimit`. An answer that comes later still refreshes
 * the page, so the summary shows the version an install would pull.
 */
export function useImageCheck(refresh: () => Promise<void>): boolean {
  const [waiting, setWaiting] = useState(true)
  useEffect(() => {
    const run = { gone: false }
    const gone = () => run.gone
    const stop = () => {
      if (!gone()) setWaiting(false)
    }
    const timer = window.setTimeout(stop, checkLimit)
    void (async () => {
      try {
        const updates = await endpoints.updates()
        if (gone() || !shouldCheck(updates, Date.now())) return
        await endpoints.checkUpdates()
        if (!gone()) await refresh()
      } catch (error) {
        // Without an answer the wizard shows the version the manager has now.
        if (!(error instanceof ApiError)) throw error
      } finally {
        window.clearTimeout(timer)
        stop()
      }
    })()
    return () => {
      run.gone = true
      window.clearTimeout(timer)
    }
  }, [refresh])
  return waiting
}
