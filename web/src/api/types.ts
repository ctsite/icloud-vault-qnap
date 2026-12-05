/**
 * The manager API, as docs/api.md describes it. Every request and response
 * of the page is typed here.
 */

/** A text from the manager: the English sentence (the translation key) and its values. */
export interface Msg {
  key: string
  args?: Record<string, string | number>
}

export interface PhotoFolder {
  /** The folder on the NAS. */
  host: string
  /** Where the container sees it: `/icloud`, `/icloud2`, … (never changes once used). */
  container: string
}

export interface NasUserRef {
  name: string
  uid: number
  gid: number
}

/** Another NAS folder for Vault for iCloud to read. */
export interface ExtraFolder {
  host: string
  /** The place inside Vault for iCloud: /mnt/scan-inbox. */
  container: string
  readOnly: boolean
}

export type NetworkMode = 'nas' | 'own'

/** Whose address the website has, and its ports (docs/api.md, "Config"). */
export interface Network {
  mode: NetworkMode
  /** The NAS interface of an own address (kept with the NAS's address, for going back). */
  iface: string
  /** The fixed address; '' for one the router gives (DHCP). */
  ip: string
  /** The own address's MAC address, kept through every recreate. */
  mac: string
  /** The ports Vault for iCloud listens on (its website changes them). */
  httpPort: number
  httpsPort: number
  /** The NAS's side of the mapping; null with an own address. */
  nasHttpPort: number | null
  nasHttpsPort: number | null
  /**
   * The domain name the page opens the website with ('' for none). Saved at
   * once (`PUT /service/domain`), never applied with the rest.
   */
  domain: string
}

export interface Config {
  folders: {
    data: string
    cache: string
    photos: PhotoFolder[]
    /** The HTTPS certificate folder; '' for none. */
    certificates: string
    extra: ExtraFolder[]
  }
  network: Network
  user: NasUserRef
}

/** An interface of the NAS an own address can be on (`GET /networks`). */
export interface NetworkInterface {
  iface: string
  /** Its name in QTS: Adapter 1+2. */
  name: string
  switchName: string | null
  subnet: string | null
  gateway: string | null
  nasAddress: string | null
  first: string | null
  last: string | null
  default: boolean
}

/** Where the website is (`GET /service`). */
export interface Address {
  /** With an own address: the fixed one or the router's; null with the NAS's address or while stopped. */
  ip: string | null
  /** DHCP: since when it has this address. */
  since: string | null
  /** DHCP: the router gave another address since it was last seen. */
  moved: { from: string; at: string } | null
  network: NetworkInterface | null
}

export type ContainerStatus =
  'running' | 'starting' | 'unhealthy' | 'restarting' | 'stopped' | 'exited'

export interface Container {
  name: string
  id: string
  daemon: 'system-docker'
  status: ContainerStatus
  startedAt: string | null
  finishedAt: string | null
  exitCode: number | null
  restartCount: number
  version: string
  image: string
  /** The container's host name now (the next one follows the domain name). */
  hostname: string
}

/** Why an install pulls the version built into the package instead of a release of GitHub's. */
export type ImageFallback = 'unchecked' | 'unreachable' | 'rate_limited' | 'none_fits'

/** What an install pulls now (docs/api.md, `GET /service` `image`). */
export interface ImageInfo {
  version: string
  /** The image, by digest (by tag only for a built-in version without one). */
  reference: string
  /** 0 while the registry has not told it. */
  sizeBytes: number
  /** `github`: the newest release this package can run; `package`: the version built into it. */
  source: 'github' | 'package'
  reason: ImageFallback | null
}

export interface Service {
  installed: boolean
  container: Container | null
  config: Config | null
  address: Address | null
  /** What the service reports of its HTTPS; none yet. */
  https: null
  setupCode: string | null
  job: Job | null
  /** Only when not installed: what the wizard starts from. */
  defaults?: Config
  /** Only when not installed: the config of the container removed last, or of an install that failed. */
  previous?: Config | null
  /** Why `previous` is there: `removed` (a container was removed) or `failed` (an install did not finish). */
  previousKind?: 'removed' | 'failed' | null
  image?: ImageInfo
}

export interface Session {
  user: string
  manager: {
    version: string
    arch: string
    protocol: number
    supportedImages: string
    /** The version built into the package (what an install pulls is `Service.image`). */
    defaultImage: string
  }
  nas: { hostname: string; timezone: string }
  docker: { ok: boolean; version: string | null; error: Msg | null }
}

export interface Stats {
  cpuPercent: number | null
  memoryBytes: number | null
  memoryLimitBytes: number | null
}

export type LogLevel = 'error' | 'warn' | 'info' | 'debug'

export interface LogLine {
  time: string
  level: LogLevel | null
  text: string
}

export interface Logs {
  lines: LogLine[]
  truncated: boolean
}

export interface PackageRelease {
  version: string
  publishedAt: string
  notesUrl: string
  fileName: string
  sizeBytes: number
  sha256: string
}

export interface ServiceRelease {
  version: string
  publishedAt: string
  notesUrl: string
  image: string
  sizeBytes: number
  requiresPackage: string | null
}

export interface Updates {
  checkedAt: string | null
  error: Msg | null
  package: { current: string; available: PackageRelease | null }
  service: { current: string; available: ServiceRelease | null }
}

export type UpgradeTarget = 'service' | 'package' | 'all'

export type JobKind =
  | 'install'
  | 'apply'
  | 'ports'
  | 'upgrade'
  | 'package_upgrade'
  | 'start'
  | 'stop'
  | 'restart'
  | 'remove'

export type JobStatus = 'running' | 'waiting' | 'succeeded' | 'failed' | 'rolled_back' | 'cancelled'

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export interface JobStep {
  key: string
  label: Msg
  status: StepStatus
  detail: Msg | null
  progress: { percent: number | null; detail: Msg | null } | null
}

export type FailureReason =
  | 'download_failed'
  | 'disk_full'
  | 'port_in_use'
  | 'address_in_use'
  | 'address_timeout'
  | 'network_missing'
  | 'folder_unwritable'
  | 'health_timeout'
  | 'out_of_memory'
  | 'exited'
  | 'checksum_mismatch'
  | 'signature_refused'
  | 'install_failed'
  | 'docker_error'
  | 'unknown'

export interface Failure {
  reason: FailureReason
  seconds: number | null
  freeBytes: number | null
  exitCode: number | null
  previous: string | null
  /** What the failure is about, when it is about an address, a network or a port. */
  address?: string | null
  mac?: string | null
  network?: string | null
  port?: number | null
  field?: string | null
  by?: string | null
  name?: string | null
  detail: Msg | null
}

export interface JobPlan {
  id: string
  step: number
  of: number
  next: { kind: 'upgrade'; to: string } | null
}

export type JobLogEntry = { time: string; msg: Msg } | { time: string; raw: string }

export type Change = 'network' | 'ports' | 'folders' | 'certificates' | 'extra' | 'user'

export interface JobResult {
  version?: string
  restartedAt?: string
  downtimeSeconds?: number
  changed?: Change[]
  keptFolders?: boolean
}

/** The four ports of a network, before or after a change. */
export interface Ports {
  httpPort: number
  httpsPort: number
  nasHttpPort: number | null
  nasHttpsPort: number | null
}

export interface Job {
  id: string
  kind: JobKind
  status: JobStatus
  origin: 'page' | 'service'
  from: string | null
  to: string | null
  plan: JobPlan | null
  /** A change of ports the website asked for. */
  ports?: { from: Ports; to: Ports } | null
  steps: JobStep[]
  failure: Failure | null
  result: JobResult | null
  startedAt: string
  finishedAt: string | null
  log?: JobLogEntry[]
  nextOffset?: number
}

export interface Started {
  jobId: string
  planId?: string | null
}

export interface FolderEntry {
  name: string
  path: string
  selectable: boolean
}

export interface FolderListing {
  path: string
  parent: string | null
  dirs: FolderEntry[]
  freeBytes: number | null
}

export type NoteLevel = 'error' | 'warning' | 'info'

export interface FolderNotes {
  /** `readOnly`: the folder can only be mounted read-only. */
  fields: Record<string, { level: NoteLevel; msg: Msg; readOnly?: boolean }>
}

export interface PortCheck {
  valid: boolean
  available: boolean
  usedBy: { kind: 'qts' | 'container' | 'process'; name: string | null } | null
  msg: Msg
}

/** `POST /check/ip`. */
export interface IpCheck {
  valid: boolean
  available: boolean
  reason: 'container' | 'lan' | 'unchecked' | null
  msg: Msg
  mac: string | null
  name: string | null
}

/** What a DNS check says about a domain name (`POST /check/domain`). */
export type DomainState = 'here' | 'elsewhere' | 'missing' | 'found' | 'unchecked'

/** `POST /check/domain`. */
export interface DomainCheck {
  valid: boolean
  /** null for a name that is not one (`msg` says why). */
  state: DomainState | null
  /** The name's IPv4 addresses. */
  resolves: string[]
  /** The website's addresses it was compared with, the one to point it at first; none before an address is known. */
  expected: string[]
  msg: Msg | null
}

/** The network a DNS check compares with; the container's when it is left out. */
export interface DomainTarget {
  mode: NetworkMode
  ip: string
}

/** `GET /network/mapping`. */
export interface Mapping {
  nasHttpPort: number
  nasHttpsPort: number
}

export interface NasUser {
  name: string
  uid: number
  gid: number
  group: string
  admin: boolean
}

export type ErrorCode =
  | 'bad_request'
  | 'auth_required'
  | 'admin_required'
  | 'missing_header'
  | 'bad_origin'
  | 'not_found'
  | 'method_not_allowed'
  | 'busy'
  | 'conflict'
  | 'no_changes'
  | 'no_update'
  | 'package_too_old'
  | 'validation'
  | 'internal'
  | 'docker_error'
  | 'docker_unavailable'
  | 'qts_unavailable'

export interface ApiErrorBody {
  /** An ErrorCode, or one this page does not know yet. */
  code: string
  message: string
  msg?: Msg
  fields?: Record<string, Msg>
  details?: Record<string, unknown>
}

export type Envelope<T> = { ok: true; data: T } | { ok: false; error: ApiErrorBody }

/** Final job statuses: polling stops. */
export function isFinal(status: JobStatus): boolean {
  return status !== 'running' && status !== 'waiting'
}
