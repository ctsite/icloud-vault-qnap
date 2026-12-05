import { api } from './client'
import type {
  Config,
  DomainCheck,
  DomainTarget,
  FolderListing,
  FolderNotes,
  IpCheck,
  Job,
  Logs,
  Mapping,
  NasUser,
  NetworkInterface,
  PortCheck,
  Service,
  Session,
  Started,
  Stats,
  Updates,
  UpgradeTarget,
} from './types'

/** One function per endpoint of docs/api.md. */
export const endpoints = {
  session: (signal?: AbortSignal) => api.get<Session>('/session', { signal }),
  /** The session, leaving page-wide errors to the caller (while the package replaces itself). */
  sessionQuiet: () => api.get<Session>('/session', { quiet: true }),
  service: (signal?: AbortSignal) => api.get<Service>('/service', { signal }),
  stats: (signal?: AbortSignal) => api.get<Stats>('/service/stats', { signal }),
  logs: (tail: number, errorsOnly: boolean, signal?: AbortSignal) =>
    api.get<Logs>('/service/logs', {
      query: { tail, level: errorsOnly ? 'error' : undefined },
      signal,
    }),
  /** `image`: the reference the page showed, which the manager compares with its choice. */
  install: (config: Config, image?: string) => api.post<Started>('/service', { config, image }),
  apply: (config: Config) => api.put<Started>('/service/config', { config }),
  saveDomain: (domain: string) => api.put<{ domain: string }>('/service/domain', { domain }),
  start: () => api.post<Started>('/service/start'),
  stop: () => api.post<Started>('/service/stop'),
  restart: () => api.post<Started>('/service/restart'),
  remove: () => api.del<Started>('/service'),
  updates: (signal?: AbortSignal) => api.get<Updates>('/updates', { signal }),
  checkUpdates: () => api.post<Updates>('/updates/check'),
  upgrade: (target: UpgradeTarget) => api.post<Started>('/upgrades', { target }),
  jobs: (active = false) =>
    api.get<{ jobs: Job[] }>('/jobs', { query: { active: active ? 1 : undefined } }),
  job: (id: string, offset: number, signal?: AbortSignal) =>
    api.get<Job>(`/jobs/${encodeURIComponent(id)}`, { query: { offset }, signal }),
  folders: (path: string | null, signal?: AbortSignal) =>
    api.get<FolderListing>('/fs', { query: { path: path ?? undefined }, signal }),
  makeFolder: (path: string) => api.post<{ path: string }>('/fs/mkdir', { path }),
  checkFolders: (config: Config, signal?: AbortSignal) =>
    api.post<FolderNotes>('/check/folders', { config }, { signal }),
  checkPort: (port: number, signal?: AbortSignal) =>
    api.post<PortCheck>('/check/port', { port }, { signal }),
  users: (signal?: AbortSignal) => api.get<{ users: NasUser[] }>('/nas/users', { signal }),
  networks: (signal?: AbortSignal) =>
    api.get<{ networks: NetworkInterface[] }>('/networks', { signal }),
  checkIp: (iface: string, ip: string, signal?: AbortSignal) =>
    api.post<IpCheck>('/check/ip', { iface, ip }, { signal }),
  checkDomain: (domain: string, target: DomainTarget | null, host: string, signal?: AbortSignal) =>
    api.post<DomainCheck>('/check/domain', { domain, ...target, host }, { signal }),
  mapping: (httpPort: number, httpsPort: number, signal?: AbortSignal) =>
    api.get<Mapping>('/network/mapping', { query: { httpPort, httpsPort }, signal }),
  addressSeen: () => api.post<Record<string, never>>('/service/address/seen'),
}
