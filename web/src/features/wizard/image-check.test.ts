import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { checkLimit, freshFor, shouldCheck, useImageCheck } from './image-check'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Updates } from '@/api/types'
import { createDb } from '@/mocks/db'

const now = Date.parse('2026-12-05T08:00:00Z')

function updates(checkedAt: string | null, failed = false): Updates {
  const db = createDb('fresh')
  return { ...db.updates, checkedAt, error: failed ? { key: 'GitHub could not be reached' } : null }
}

describe('when the wizard asks GitHub', () => {
  it('asks when never asked, after a failure, or when the answer is old', () => {
    expect(shouldCheck(updates(null), now)).toBe(true)
    expect(shouldCheck(updates(new Date(now - 60_000).toISOString(), true), now)).toBe(true)
    expect(shouldCheck(updates(new Date(now - freshFor).toISOString()), now)).toBe(true)
    expect(shouldCheck(updates(new Date(now - freshFor + 1_000).toISOString()), now)).toBe(false)
  })
})

describe('the wizard waiting for GitHub', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(now)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for the answer, then shows what the manager chose from it', async () => {
    vi.spyOn(endpoints, 'updates').mockResolvedValue(updates(null))
    const check = vi.spyOn(endpoints, 'checkUpdates').mockResolvedValue(updates(null))
    const refresh = vi.fn(() => Promise.resolve())
    const { result } = renderHook(() => useImageCheck(refresh))
    expect(result.current).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(check).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(result.current).toBe(false)
  })

  it('does not ask again when GitHub answered a moment ago', async () => {
    vi.spyOn(endpoints, 'updates').mockResolvedValue(updates(new Date(now - 60_000).toISOString()))
    const check = vi.spyOn(endpoints, 'checkUpdates')
    const refresh = vi.fn(() => Promise.resolve())
    const { result } = renderHook(() => useImageCheck(refresh))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(check).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    expect(result.current).toBe(false)
  })

  it('stops waiting after 15 seconds, and still takes an answer that comes later', async () => {
    vi.spyOn(endpoints, 'updates').mockResolvedValue(updates(null))
    let answer: (value: Updates) => void = () => undefined
    vi.spyOn(endpoints, 'checkUpdates').mockReturnValue(
      new Promise<Updates>((resolve) => {
        answer = resolve
      }),
    )
    const refresh = vi.fn(() => Promise.resolve())
    const { result } = renderHook(() => useImageCheck(refresh))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(checkLimit - 1)
    })
    expect(result.current).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(result.current).toBe(false)
    expect(refresh).not.toHaveBeenCalled()
    await act(async () => {
      answer(updates(new Date(now).toISOString()))
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('shows what the manager has when the check fails', async () => {
    vi.spyOn(endpoints, 'updates').mockResolvedValue(updates(null))
    vi.spyOn(endpoints, 'checkUpdates').mockRejectedValue(
      new ApiError(
        503,
        { code: 'docker_unavailable' },
        { key: 'Container Station is not running' },
      ),
    )
    const refresh = vi.fn(() => Promise.resolve())
    const { result } = renderHook(() => useImageCheck(refresh))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(result.current).toBe(false)
  })
})
