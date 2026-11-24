import { useEffect, useState } from 'react'
import type { useTranslation } from 'react-i18next'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import type { Config, FolderNotes, Msg, NasUser, NoteLevel, PortCheck } from '@/api/types'
import { parsePort, portProblem } from '@/lib/port'

/** A note under a field: an error (red), a warning, or information. */
export interface FieldNote {
  level: NoteLevel
  msg: Msg
}

/** The manager's notes on the folders (existing data, permissions), asked again shortly after each change. */
export function useFolderNotes(config: Config | null): FolderNotes['fields'] {
  const [answer, setAnswer] = useState<{ key: string; notes: FolderNotes['fields'] }>({
    key: '',
    notes: {},
  })
  const key = config ? JSON.stringify(config.folders) : ''
  useEffect(() => {
    if (!config) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      endpoints.checkFolders(config, controller.signal).then(
        (result) => setAnswer({ key, notes: result.fields }),
        (error: unknown) => {
          if (!(error instanceof ApiError) && !(error instanceof DOMException)) throw error
        },
      )
    }, 350)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
    // The key stands for the folders.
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

/** The port typed, checked on the NAS shortly after each change. */
export function usePortCheck(text: string): PortState {
  const [answer, setAnswer] = useState<{ text: string; check: PortCheck | null } | null>(null)
  const problem = portProblem(text)
  useEffect(() => {
    if (portProblem(text)) return
    const port = parsePort(text) ?? 0
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      endpoints.checkPort(port, controller.signal).then(
        (check) => setAnswer({ text, check }),
        (error: unknown) => {
          if (!(error instanceof ApiError) && !(error instanceof DOMException)) throw error
          if (error instanceof ApiError) setAnswer({ text, check: null })
        },
      )
    }, 300)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [text])
  if (problem) return { state: 'invalid', msg: problem }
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

/** The NAS users the service can run as. */
export function useNasUsers(): NasUser[] | null {
  const [users, setUsers] = useState<NasUser[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    endpoints.users(controller.signal).then(
      (result) => setUsers(result.users),
      (error: unknown) => {
        if (!(error instanceof ApiError) && !(error instanceof DOMException)) throw error
      },
    )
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
