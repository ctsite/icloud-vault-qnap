import { useEffect, useState } from 'react'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { DomainCheck, DomainTarget, Msg } from '@/api/types'
import { domainProblem, normalizeDomain } from '@/lib/network'

export type DomainCheckState =
  | { state: 'idle' }
  | { state: 'invalid'; msg: Msg }
  | { state: 'checking' }
  | { state: 'done'; check: DomainCheck }

/** How long the typing has to stop before the name is checked. */
const settleMs = 500

/**
 * A domain name as typed, checked once the typing stops for half a second:
 * its form here, where it points by the manager (the NAS looks it up).
 * `target` is the network to compare with; null for the container's. Without
 * `compare` (a fixed address not typed in full yet) only the form is checked.
 * `again` asks once more.
 */
export function useDomainCheck(
  text: string,
  target: DomainTarget | null,
  compare = true,
): DomainCheckState & { again: () => void } {
  const name = normalizeDomain(text)
  const [settled, setSettled] = useState(name)
  const [answer, setAnswer] = useState<{ key: string; check: DomainCheck | null } | null>(null)
  const [round, setRound] = useState(0)
  const mode = target?.mode ?? null
  const ip = target ? target.ip.trim() : null
  const key = JSON.stringify([settled, mode, ip, round])
  const ask = compare && settled !== '' && settled === name && !domainProblem(settled)
  useEffect(() => {
    if (name === settled) return
    const timer = window.setTimeout(() => setSettled(name), settleMs)
    return () => window.clearTimeout(timer)
  }, [name, settled])
  useEffect(() => {
    if (!ask) return
    const controller = new AbortController()
    endpoints
      .checkDomain(
        settled,
        mode ? { mode, ip: ip ?? '' } : null,
        window.location.hostname,
        controller.signal,
      )
      .then(
        (check) => setAnswer({ key, check }),
        (error: unknown) => {
          if (!(error instanceof ApiError) && !(error instanceof DOMException)) throw error
          if (error instanceof ApiError) setAnswer({ key, check: null })
        },
      )
    return () => controller.abort()
    // The key stands for the name, the network and the round.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ask])
  const again = () => setRound((value) => value + 1)
  if (!name) return { state: 'idle', again }
  // Still typing: a name that may be one is about to be checked.
  if (name !== settled)
    return domainProblem(name) || !compare ? { state: 'idle', again } : { state: 'checking', again }
  const problem = domainProblem(name)
  if (problem) return { state: 'invalid', msg: problem, again }
  if (!compare) return { state: 'idle', again }
  if (answer?.key !== key) return { state: 'checking', again }
  if (!answer.check) return { state: 'idle', again }
  if (!answer.check.valid && answer.check.msg)
    return { state: 'invalid', msg: answer.check.msg, again }
  return { state: 'done', check: answer.check, again }
}
