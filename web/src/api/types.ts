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
  /** Where the container sees it: `/photos`, `/photos2`, … (never changes once used). */
  container: string
}

export interface NasUserRef {
  name: string
  uid: number
  gid: number
}

export interface Config {
  folders: {
    data: string
    cache: string
    photos: PhotoFolder[]
  }
  port: number
  user: NasUserRef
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
}

export interface ImageInfo {
  version: string
  reference: string
  sizeBytes: number
}

export interface Service {
  installed: boolean
  container: Container | null
  config: Config | null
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
  'install' | 'apply' | 'upgrade' | 'package_upgrade' | 'start' | 'stop' | 'restart' | 'remove'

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
  detail: Msg | null
}

export interface JobPlan {
  id: string
  step: number
  of: number
  next: { kind: 'upgrade'; to: string } | null
}

export type JobLogEntry = { time: string; msg: Msg } | { time: string; raw: string }

export interface JobResult {
  version?: string
  restartedAt?: string
  downtimeSeconds?: number
  changed?: ('folders' | 'port' | 'user')[]
  keptFolders?: boolean
}

export interface Job {
  id: string
  kind: JobKind
  status: JobStatus
  origin: 'page' | 'service'
  from: string | null
  to: string | null
  plan: JobPlan | null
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
  fields: Record<string, { level: NoteLevel; msg: Msg }>
}

export interface PortCheck {
  valid: boolean
  available: boolean
  usedBy: { kind: 'qts' | 'container' | 'process'; name: string | null } | null
  msg: Msg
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
