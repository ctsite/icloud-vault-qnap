import { describe, expect, it, vi } from 'vitest'

import { ApiError } from './client'
import { emptyJobView, mergeJob, nextDelay, pollJob } from './jobs'
import type { Job } from './types'

function job(status: Job['status'], log: string[], nextOffset: number): Job {
  return {
    id: 'j1',
    kind: 'upgrade',
    status,
    origin: 'page',
    from: '1.3.2',
    to: '1.4.0',
    plan: null,
    steps: [],
    failure: null,
    result: null,
    startedAt: '2026-11-24T02:23:12Z',
    finishedAt: null,
    log: log.map((key) => ({ time: '2026-11-24T02:23:12Z', msg: { key } })),
    nextOffset,
  }
}

function next(answers: Job[]): Job {
  const answer = answers.shift()
  if (!answer) throw new Error('no answer left')
  return answer
}

const networkError = () => new ApiError(0, { code: 'network' }, { key: 'x' })

describe('merging polls', () => {
  it('appends new log entries and moves the offset', () => {
    let view = mergeJob(emptyJobView, job('running', ['a', 'b'], 2))
    view = mergeJob(view, job('running', ['c'], 3))
    expect(view.log.map((entry) => ('msg' in entry ? entry.msg.key : ''))).toEqual(['a', 'b', 'c'])
    expect(view.offset).toBe(3)
    expect(view.job?.log).toBeUndefined()
  })

  it('never adds an entry twice when an answer repeats entries it already had', () => {
    let view = mergeJob(emptyJobView, job('running', ['a', 'b'], 2))
    view = mergeJob(view, job('running', ['a', 'b', 'c'], 3))
    expect(view.log).toHaveLength(3)
    view = mergeJob(view, job('running', [], 3))
    expect(view.log).toHaveLength(3)
  })

  it('backs off while the NAS does not answer', () => {
    expect([0, 1, 2, 3, 8].map(nextDelay)).toEqual([1000, 2000, 3000, 5000, 5000])
  })
})

describe('polling a job', () => {
  it('asks with the offset it has, until the job is final', async () => {
    const answers = [job('running', ['a'], 1), job('running', ['b'], 2), job('succeeded', ['c'], 3)]
    const fetchJob = vi.fn((_id: string, _offset: number) => Promise.resolve(next(answers)))
    const views: number[] = []
    const result = await pollJob(
      'j1',
      (view) => views.push(view.log.length),
      new AbortController().signal,
      {
        fetchJob,
        sleep: () => Promise.resolve(),
      },
    )
    expect(fetchJob.mock.calls.map((call) => call[1])).toEqual([0, 1, 2])
    expect(views).toEqual([1, 2, 3])
    expect(result.job?.status).toBe('succeeded')
  })

  it('keeps going through network errors and 5xx answers, and says since when', async () => {
    const answers: (Job | ApiError)[] = [
      job('running', ['a'], 1),
      networkError(),
      new ApiError(502, { code: 'http' }, { key: 'x' }),
      job('succeeded', ['b'], 2),
    ]
    const delays: number[] = []
    let clock = 1000
    const seen: (number | null)[] = []
    const result = await pollJob(
      'j1',
      (view) => seen.push(view.unreachableSince),
      new AbortController().signal,
      {
        fetchJob: () => {
          const next = answers.shift()
          return next instanceof ApiError || !next
            ? Promise.reject(next ?? new Error('no answer'))
            : Promise.resolve(next)
        },
        sleep: (ms) => {
          delays.push(ms)
          clock += ms
          return Promise.resolve()
        },
        now: () => clock,
      },
    )
    expect(delays).toEqual([1000, 2000, 3000])
    expect(seen).toEqual([null, 2000, 2000, null])
    expect(result.log).toHaveLength(2)
    expect(result.error).toBeNull()
  })

  it('stops at a job the NAS does not know', async () => {
    const result = await pollJob('gone', () => undefined, new AbortController().signal, {
      fetchJob: () =>
        Promise.reject(new ApiError(404, { code: 'not_found' }, { key: 'Not found' })),
      sleep: () => Promise.resolve(),
    })
    expect(result.error?.status).toBe(404)
  })

  it('stops when the page leaves', async () => {
    const controller = new AbortController()
    const fetchJob = vi.fn(() => {
      controller.abort()
      return Promise.resolve(job('running', [], 0))
    })
    await pollJob('j1', () => undefined, controller.signal, {
      fetchJob,
      sleep: () => Promise.resolve(),
    })
    expect(fetchJob).toHaveBeenCalledTimes(1)
  })
})
