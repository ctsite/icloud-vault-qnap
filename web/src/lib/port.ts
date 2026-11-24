import { msg } from '@/api/messages'
import type { Msg } from '@/api/types'

/** The ports a container may be published on (docs/api.md, "Config"). */
export const minPort = 1024
export const maxPort = 65535

/** The port typed, or null when it is not a whole number. */
export function parsePort(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d{1,5}$/.test(trimmed)) return null
  return Number(trimmed)
}

/** What is wrong with the port typed, or null; the same message as the manager's check. */
export function portProblem(text: string): Msg | null {
  const port = parsePort(text)
  if (port === null || port < minPort || port > maxPort) {
    return { key: msg('Enter a port from {min} to {max}'), args: { min: minPort, max: maxPort } }
  }
  return null
}

/** The address of the service as this browser reaches the NAS. */
export function serviceUrl(port: number, hostname: string = window.location.hostname): string {
  const host = hostname.includes(':') ? `[${hostname}]` : hostname
  return `http://${host}:${port}`
}
