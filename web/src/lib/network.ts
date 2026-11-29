import type { TFunction } from 'i18next'

import { msg } from '@/api/messages'
import type { Address, Msg, Network, NetworkInterface } from '@/api/types'

/**
 * Where the website is, and the rules the page checks while someone types:
 * the ports and a fixed address (docs/api.md, "Config"). The manager checks
 * the same again, and the rest (who uses a port or an address) only it can.
 */

/** Vault for iCloud's own ports with the NAS's address, and with its own. */
export const sharedPorts = { http: 8484, https: 8485 } as const
export const ownPorts = { http: 80, https: 443 } as const

/** The ports on the NAS a mapping may use. */
export const minNasPort = 1024
export const maxPort = 65535

/** The number typed, or null when it is not a whole number. */
export function parseNumber(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d{1,5}$/.test(trimmed)) return null
  return Number(trimmed)
}

/** What is wrong with a port on the NAS (the NAS's side of a mapping). */
export function nasPortProblem(text: string): Msg | null {
  const port = parseNumber(text)
  if (port === null || port < 1 || port > maxPort) {
    return { key: msg('Enter a port from {min} to {max}'), args: { min: minNasPort, max: maxPort } }
  }
  if (port < minNasPort) {
    return {
      key: msg('The NAS keeps the ports below 1024 for itself. Enter one from 1024 to 65535.'),
    }
  }
  return null
}

/** What is wrong with a port Vault for iCloud listens on. */
export function servicePortProblem(text: string): Msg | null {
  const port = parseNumber(text)
  if (port === null || port < 1 || port > maxPort) {
    return { key: msg('Enter a port from {min} to {max}'), args: { min: 1, max: maxPort } }
  }
  return null
}

export const sameNasPorts: Msg = {
  key: msg("The website and HTTPS can't use the same port on the NAS."),
}
export const sameServicePorts: Msg = { key: msg("The website and HTTPS can't use the same port.") }

/** What is wrong with the form of a fixed address; the rest is asked of the manager. */
export function addressFormProblem(text: string): Msg | null {
  const trimmed = text.trim()
  if (!trimmed) return { key: msg('Enter an address, for example 192.168.1.50.') }
  const parts = trimmed.split('.')
  const ok =
    parts.length === 4 &&
    parts.every(
      (part) => /^\d{1,3}$/.test(part) && Number(part) <= 255 && String(Number(part)) === part,
    )
  return ok ? null : { key: msg('An address looks like 192.168.1.50: four numbers from 0 to 255.') }
}

/** The website's address in three parts: the scheme (shown muted), the host and the port. */
export interface WebsiteAddress {
  scheme: string
  /** null: not known yet (an address the router will give). */
  host: string | null
  /** The first three parts of the network, for an address not known yet: `192.168.1.`. */
  prefix: string | null
  /** null for the scheme's own port. */
  port: number | null
}

function bracketed(host: string): string {
  return host.includes(':') ? `[${host}]` : host
}

/**
 * Where the website is: with the NAS's address, the host this page was opened
 * with and the NAS's port; with its own address, that address (the fixed one,
 * or the one the router gave) and its own port.
 */
export function websiteAddress(
  network: Network,
  address: Address | null,
  pageHost: string,
  iface: NetworkInterface | null = null,
): WebsiteAddress {
  if (network.mode === 'nas') {
    const port = network.nasHttpPort ?? network.httpPort
    return {
      scheme: 'http://',
      host: bracketed(pageHost),
      prefix: null,
      port: port === 80 ? null : port,
    }
  }
  const port = network.httpPort === 80 ? null : network.httpPort
  const host = address?.ip ?? (network.ip.trim() || null)
  const nas = iface?.nasAddress ?? address?.network?.nasAddress ?? null
  const prefix = host ? null : nas ? `${nas.split('.').slice(0, 3).join('.')}.` : null
  return { scheme: 'http://', host, prefix, port }
}

/** The address as text, or null when its host is not known yet. */
export function addressText(a: WebsiteAddress): string | null {
  if (!a.host) return null
  return `${a.scheme}${a.host}${a.port === null ? '' : `:${a.port}`}`
}

/** The longest domain name (RFC 1123), and the longest host name Linux gives a container. */
export const maxDomain = 253
const maxHostname = 64
/** The container's host name when there is no domain name it can take. */
export const containerName = 'icloud-vault'

/** A domain name as it is kept: without spaces around it or a dot at its end, in lower case. */
export function normalizeDomain(text: string): string {
  return text.trim().replace(/\.+$/, '').toLowerCase()
}

/**
 * What is wrong with a domain name as typed (the manager's rules, docs/api.md
 * `network.domain`); null for a good one and for none.
 */
export function domainProblem(text: string): Msg | null {
  const name = normalizeDomain(text)
  if (!name) return null
  if (name.length > maxDomain) return { key: msg('The name is too long: 253 characters at most.') }
  const letters: Msg = {
    key: msg(
      'The name can only use letters, digits, hyphens and dots, for example photos.example.com.',
    ),
  }
  if (!/^[a-z0-9.-]+$/.test(name)) return letters
  if (!name.includes('.')) {
    return {
      key: msg('Enter the whole name, with at least one dot, for example photos.example.com.'),
    }
  }
  const labels = name.split('.')
  if (labels.every((label) => /^\d+$/.test(label))) {
    return {
      key: msg('This is an address, not a name. Enter a name, for example photos.example.com.'),
    }
  }
  const good = (label: string) =>
    label.length > 0 && label.length <= 63 && !label.startsWith('-') && !label.endsWith('-')
  if (!labels.every(good) || /^\d+$/.test(labels[labels.length - 1] ?? '')) return letters
  return null
}

/** The host name the next container gets: the domain name when Linux can take it, else `icloud-vault`. */
export function hostnameFor(domain: string): string {
  return domain && domain.length <= maxHostname && !domainProblem(domain) ? domain : containerName
}

/** The address this page opens the website with: by its domain name when there is one (the same port). */
export function namedAddress(address: WebsiteAddress, domain: string): WebsiteAddress {
  return domain ? { ...address, host: domain, prefix: null } : address
}

/** How long the website is away, by the network it has (or will have). */
export type Downtime = 'restart' | 'apply' | 'upgrade'

export function downtime(t: TFunction, network: Network | null, what: Downtime): string {
  const seconds = (count: number) => t('{count} seconds', { count })
  const minutes = (count: number) =>
    t('{count} minutes', { count, defaultValue_one: '{count} minute' })
  if (!network || network.mode === 'nas') {
    if (what === 'restart') return seconds(20)
    if (what === 'apply') return seconds(30)
    return minutes(1)
  }
  if (network.ip.trim()) {
    if (what === 'restart') return seconds(40)
    if (what === 'apply') return minutes(1)
    return minutes(2)
  }
  if (what === 'restart') return minutes(1)
  if (what === 'apply') return t('{from} to {to} minutes', { from: 1, to: 2 })
  return minutes(2)
}

/** The network a page opened with: the interface of an own address. */
export function interfaceOf(
  networks: readonly NetworkInterface[] | null,
  iface: string,
): NetworkInterface | null {
  return networks?.find((candidate) => candidate.iface === iface) ?? null
}
