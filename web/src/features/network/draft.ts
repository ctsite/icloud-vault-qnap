import { msg } from '@/api/messages'
import type { Msg, Network, NetworkInterface } from '@/api/types'
import {
  ipNote,
  portNote,
  useIpCheck,
  useNasPortCheck,
  type IpState,
  type PortState,
} from '@/features/config/checks'
import {
  ownPorts,
  sameNasPorts,
  sameServicePorts,
  servicePortProblem,
  sharedPorts,
} from '@/lib/network'

/**
 * The network as it is edited: the network of the config, and whether an own
 * address is fixed (an empty fixed address is not DHCP).
 */
export interface NetworkDraft extends Network {
  fixed: boolean
}

export function draftOf(network: Network): NetworkDraft {
  return { ...network, fixed: network.ip.trim() !== '' }
}

/** The network a draft sends to the manager. */
export function networkOf(draft: NetworkDraft): Network {
  const { fixed, ...network } = draft
  if (network.mode === 'own') {
    return {
      ...network,
      ip: fixed ? network.ip.trim() : '',
      nasHttpPort: null,
      nasHttpsPort: null,
    }
  }
  return network
}

/** The checks of a network draft, and what keeps it from being used. */
export interface NetworkChecks {
  http: PortState
  https: PortState
  ip: IpState & { again: () => void }
  /** Problems by field path (`network.nasHttpPort`, `network.ip` …). */
  problems: Record<string, Msg>
  /** A check has not answered yet. */
  checking: boolean
}

/**
 * Checks a draft as it is typed: the NAS's ports (with the NAS's address), the
 * network and the fixed address (with its own), Vault for iCloud's ports
 * where they can be typed. `saved` is the network the container runs with:
 * the ports it publishes are free for it.
 */
export function useNetworkChecks(
  draft: NetworkDraft,
  saved: Network | null,
  networks: NetworkInterface[] | null,
  { servicePorts = false }: { servicePorts?: boolean } = {},
): NetworkChecks {
  const own =
    saved?.mode === 'nas'
      ? [saved.nasHttpPort, saved.nasHttpsPort].filter((p): p is number => p !== null)
      : []
  const nas = draft.mode === 'nas'
  const http = useNasPortCheck(nas ? String(draft.nasHttpPort ?? '') : '', own)
  const https = useNasPortCheck(nas ? String(draft.nasHttpsPort ?? '') : '', own)
  const ip = useIpCheck(draft.iface, draft.ip, draft.mode === 'own' && draft.fixed)
  const problems: Record<string, Msg> = {}
  let checking = false
  if (nas) {
    for (const [field, state] of [
      ['network.nasHttpPort', http],
      ['network.nasHttpsPort', https],
    ] as const) {
      const note = portNote(state)
      if (note?.level === 'error') problems[field] = note.msg
      if (state.state === 'checking') checking = true
    }
    if (draft.nasHttpPort === draft.nasHttpsPort) problems['network.nasHttpsPort'] ??= sameNasPorts
  } else {
    if (!networks?.some((candidate) => candidate.iface === draft.iface)) {
      problems['network.iface'] = { key: msg('Choose a network') }
    }
    if (draft.fixed) {
      const note = ipNote(ip)
      if (note?.level === 'error') problems['network.ip'] = note.msg
      if (ip.state === 'checking') checking = true
    }
  }
  if (servicePorts || !nas) {
    for (const [field, value] of [
      ['network.httpPort', draft.httpPort],
      ['network.httpsPort', draft.httpsPort],
    ] as const) {
      const problem = servicePortProblem(String(value || ''))
      if (problem) problems[field] = problem
    }
    if (draft.httpPort === draft.httpsPort) problems['network.httpsPort'] ??= sameServicePorts
  }
  return { http, https, ip, problems, checking }
}

/** The defaults of each kind, when the install switches between them (the ports, unless typed). */
export function installDefaults(
  draft: NetworkDraft,
  mode: Network['mode'],
  defaults: Network,
): NetworkDraft {
  if (mode === draft.mode) return draft
  if (mode === 'own') {
    return {
      ...draft,
      mode,
      httpPort: ownPorts.http,
      httpsPort: ownPorts.https,
      nasHttpPort: null,
      nasHttpsPort: null,
    }
  }
  return {
    ...draft,
    mode,
    httpPort: defaults.httpPort || sharedPorts.http,
    httpsPort: defaults.httpsPort || sharedPorts.https,
    nasHttpPort: defaults.nasHttpPort ?? sharedPorts.http,
    nasHttpsPort: defaults.nasHttpsPort ?? sharedPorts.https,
  }
}
