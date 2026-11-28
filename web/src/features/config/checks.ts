import { useEffect, useState } from 'react'
import type { useTranslation } from 'react-i18next'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import { msg } from '@/api/messages'
import type {
  Config,
  FolderNotes,
  IpCheck,
  Msg,
  NasUser,
  NetworkInterface,
  NoteLevel,
  PortCheck,
} from '@/api/types'
import { addressFormProblem, nasPortProblem, parseNumber } from '@/lib/network'

/** A note under a field: an error (red), a warning, information, or a check that is running. */
export interface FieldNote {
  level: NoteLevel | 'checking'
  msg: Msg
}

function quiet(error: unknown) {
  if (!(error instanceof ApiError) && !(error instanceof DOMException)) throw error
}

/** The manager's notes on the folders (existing data, permissions, certificates), asked again shortly after each change. */
export function useFolderNotes(config: Config | null): FolderNotes['fields'] {
  const [answer, setAnswer] = useState<{ key: string; notes: FolderNotes['fields'] }>({
    key: '',
    notes: {},
  })
  const key = config ? JSON.stringify([config.folders, config.user.name]) : ''
  useEffect(() => {
    if (!config) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      endpoints
        .checkFolders(config, controller.signal)
        .then((result) => setAnswer({ key, notes: result.fields }), quiet)
    }, 350)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
    // The key stands for the folders and the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  // Notes about folders that have changed since are no longer true.
  return answer.key === key ? answer.notes : {}
}

export type PortState =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'invalid'; msg: Msg }
  | { state: 'done'; check: PortCheck }

/**
 * A port on the NAS as typed, checked on the NAS shortly after each change.
 * `own` are the ports the container publishes now: free for it.
 */
export function useNasPortCheck(text: string, own: readonly number[] = []): PortState {
  const [answer, setAnswer] = useState<{ text: string; check: PortCheck | null } | null>(null)
  const problem = nasPortProblem(text)
  const port = parseNumber(text)
  const mine = port !== null && own.includes(port)
  useEffect(() => {
    if (nasPortProblem(text) || mine) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      endpoints.checkPort(parseNumber(text) ?? 0, controller.signal).then(
        (check) => setAnswer({ text, check }),
        (error: unknown) => {
          quiet(error)
          if (error instanceof ApiError) setAnswer({ text, check: null })
        },
      )
    }, 300)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [text, mine])
  if (problem) return { state: 'invalid', msg: problem }
  if (mine) {
    return {
      state: 'done',
      check: { valid: true, available: true, usedBy: null, msg: { key: msg('This port is free') } },
    }
  }
  if (answer?.text !== text) return { state: 'checking' }
  return answer.check ? { state: 'done', check: answer.check } : { state: 'idle' }
}

export function portNote(state: PortState): FieldNote | null {
  if (state.state === 'invalid') return { level: 'error', msg: state.msg }
  if (state.state === 'done') {
    return { level: state.check.available ? 'info' : 'error', msg: state.check.msg }
  }
  return null
}

export type IpState =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'invalid'; msg: Msg }
  | { state: 'done'; check: IpCheck }

/**
 * A fixed address as typed: its form at once, the rest (the subnet, other
 * containers, a device on the network) asked of the manager 400 ms after the
 * typing stops. `again` asks once more (“Check again”).
 */
export function useIpCheck(
  iface: string,
  ip: string,
  enabled: boolean,
): IpState & { again: () => void } {
  const [answer, setAnswer] = useState<{ key: string; check: IpCheck | null } | null>(null)
  const [round, setRound] = useState(0)
  const key = `${iface} ${ip.trim()} ${round}`
  const problem = enabled ? addressFormProblem(ip) : null
  useEffect(() => {
    if (!enabled || addressFormProblem(ip)) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      endpoints.checkIp(iface, ip.trim(), controller.signal).then(
        (check) => setAnswer({ key, check }),
        (error: unknown) => {
          quiet(error)
          if (error instanceof ApiError) setAnswer({ key, check: null })
        },
      )
    }, 400)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
    // The key stands for the interface, the address and the round.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled])
  const again = () => setRound((value) => value + 1)
  if (!enabled) return { state: 'idle', again }
  if (problem) return { state: 'invalid', msg: problem, again }
  if (answer?.key !== key) return { state: 'checking', again }
  return answer.check ? { state: 'done', check: answer.check, again } : { state: 'idle', again }
}

/** What the address check says, as a note. */
export function ipNote(state: IpState): FieldNote | null {
  if (state.state === 'invalid') return { level: 'error', msg: state.msg }
  if (state.state === 'checking') {
    return { level: 'checking', msg: { key: msg('Checking whether another device uses it…') } }
  }
  if (state.state !== 'done') return null
  const { check } = state
  if (!check.valid || !check.available) return { level: 'error', msg: check.msg }
  return { level: check.reason === 'unchecked' ? 'warning' : 'info', msg: check.msg }
}

/** The NAS's interfaces an own address can be on; null until the manager has answered. */
export function useNetworks(): NetworkInterface[] | null {
  const [networks, setNetworks] = useState<NetworkInterface[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    endpoints.networks(controller.signal).then(
      (result) => setNetworks(result.networks),
      (error: unknown) => {
        quiet(error)
        if (error instanceof ApiError) setNetworks([])
      },
    )
    return () => controller.abort()
  }, [])
  return networks
}

/** The NAS users the service can run as. */
export function useNasUsers(): NasUser[] | null {
  const [users, setUsers] = useState<NasUser[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    endpoints.users(controller.signal).then((result) => setUsers(result.users), quiet)
    return () => controller.abort()
  }, [])
  return users
}

export function userLabel(
  t: ReturnType<typeof useTranslation>['t'],
  user: { name: string; uid: number; gid: number },
) {
  return t('{name} (UID {uid}, GID {gid})', { name: user.name, uid: user.uid, gid: user.gid })
}
