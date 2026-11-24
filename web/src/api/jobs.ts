import { useEffect, useState } from 'react'

import { ApiError } from './client'
import { endpoints } from './endpoints'
import { isFinal, type Job, type JobLogEntry } from './types'

/**
 * Following a job: `GET /jobs/{id}?offset=` once a second until it is final,
 * keeping the log entries already received. Network errors and 5xx answers
 * do not stop it (the package may be replacing itself); it backs off to every
 * 5 seconds and says since when the NAS has not answered.
 */
export interface JobView {
  job: Job | null
  log: JobLogEntry[]
  offset: number
  /** The last error, while the NAS does not answer. */
  error: ApiError | null
  /** When the NAS last stopped answering (ms), or null while it answers. */
  unreachableSince: number | null
}

export const emptyJobView: JobView = {
  job: null,
  log: [],
  offset: 0,
  error: null,
  unreachableSince: null,
}

/** Adds a poll's answer to what is known: the job replaces, the log appends. */
export function mergeJob(view: JobView, incoming: Job): JobView {
  const entries = incoming.log ?? []
  const nextOffset = incoming.nextOffset ?? view.offset + entries.length
  // An answer for an offset already passed (a late reply) adds nothing twice.
  const fresh =
    nextOffset > view.offset
      ? entries.slice(Math.max(0, entries.length - (nextOffset - view.offset)))
      : []
  const { log: _log, nextOffset: _next, ...job } = incoming
  return {
    job,
    log: [...view.log, ...fresh],
    offset: Math.max(view.offset, nextOffset),
    error: null,
    unreachableSince: null,
  }
}

export function failedPoll(view: JobView, error: ApiError, now: number): JobView {
  return { ...view, error, unreachableSince: view.unreachableSince ?? now }
}

/** Seconds until the next poll: 1 while answering, then 2, 3, 5, 5… */
export function nextDelay(failures: number): number {
  return [1000, 2000, 3000, 5000][Math.min(failures, 3)] ?? 5000
}

export interface PollOptions {
  fetchJob?: (id: string, offset: number, signal: AbortSignal) => Promise<Job>
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => number
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** Polls a job until it is final or `signal` aborts; calls `onView` after every poll. */
export async function pollJob(
  id: string,
  onView: (view: JobView) => void,
  signal: AbortSignal,
  options: PollOptions = {},
): Promise<JobView> {
  const fetchJob = options.fetchJob ?? endpoints.job
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now
  let view = emptyJobView
  let failures = 0
  const aborted = () => signal.aborted
  while (!aborted()) {
    try {
      const job = await fetchJob(id, view.offset, signal)
      view = mergeJob(view, job)
      failures = 0
    } catch (error) {
      if (aborted()) break
      if (!(error instanceof ApiError)) throw error
      // A job that does not exist (any more) will not come back.
      if (error.status === 404 || error.fatal) {
        view = { ...view, error }
        onView(view)
        return view
      }
      view = failedPoll(view, error, now())
      failures += 1
    }
    onView(view)
    if (view.job && isFinal(view.job.status)) return view
    await sleep(nextDelay(failures), signal)
  }
  return view
}

/** A job and its log, kept up to date while the component is shown. */
export function useJob(id: string | null): JobView {
  const [state, setState] = useState<{ id: string | null; view: JobView }>({
    id: null,
    view: emptyJobView,
  })
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    void pollJob(id, (view) => setState({ id, view }), controller.signal).catch(() => undefined)
    return () => controller.abort()
  }, [id])
  // A view of another job (the page moved on) is not this one's.
  return state.id === id ? state.view : emptyJobView
}
