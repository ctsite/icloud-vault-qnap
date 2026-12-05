/**
 * The mock manager's state. It lives in the tab's sessionStorage, so a reload
 * (the page reloads itself after the package upgrades) keeps it, and each tab
 * (each end-to-end test) has its own. Names, folders and addresses are made up.
 */
import type {
  Config,
  Container,
  NetworkInterface,
  Failure,
  JobKind,
  JobPlan,
  JobResult,
  LogLine,
  Msg,
  NasUser,
  Ports,
  ServiceRelease,
  Updates,
} from '@/api/types'

export type Scenario = 'fresh' | 'reinstall' | 'running' | 'ready'

export const scenarios: readonly Scenario[] = ['fresh', 'reinstall', 'running', 'ready']

export function isScenario(value: unknown): value is Scenario {
  return typeof value === 'string' && (scenarios as readonly string[]).includes(value)
}

export type Access = 'ok' | 'expired' | 'not_admin' | 'docker_down' | 'qts_down' | 'offline'

/** Failures to act out, by what they break. */
export interface Failures {
  install?: Failure['reason']
  upgrade?: Failure['reason']
  package?: Failure['reason']
  apply?: Failure['reason']
  ports?: Failure['reason']
  start?: Failure['reason']
  stop?: Failure['reason']
  restart?: Failure['reason']
  remove?: Failure['reason']
  check?: boolean
  /** A service upgrade the website cancels before it proceeds. */
  cancel?: boolean
}

export type LogSpec = { msg: Msg } | { raw: string }

export interface ScriptStep {
  key: string
  label: Msg
  /** Virtual milliseconds the step takes. */
  ms: number
  /** Ends as failed (the step where it went wrong). */
  fails?: boolean
  /** Shown before the step starts instead of it (rollback replaces cleanup). */
  placeholder?: { key: string; label: Msg }
  detail?: Msg | null
  failedDetail?: Msg | null
  progress?:
    | { kind: 'bytes'; totalBytes: number }
    | { kind: 'health'; limit: number }
    | { kind: 'address' }
    | null
  /** The job waits for the service here (status "waiting"). */
  waits?: boolean
  logStart?: LogSpec[]
  logEnd?: LogSpec[]
}

export interface MockJob {
  id: string
  kind: JobKind
  origin: 'page' | 'service'
  from: string | null
  to: string | null
  plan: JobPlan | null
  /** Real time the job started (ms). */
  startedAt: number
  /** Virtual milliseconds since the start at which the job is held still, for screenshots. */
  frozenAt: number | null
  script: ScriptStep[]
  outcome: 'succeeded' | 'failed' | 'rolled_back' | 'cancelled'
  failure: Failure | null
  result: JobResult | null
  /** The config an install or apply uses. */
  config: Config | null
  /** The image an install pulls. */
  image: string | null
  /** A change of ports: before and after. */
  ports: { from: Ports; to: Ports } | null
  /** Effects on the rest of the state, done once. */
  applied: boolean
  /** The package's version switched (package upgrade, end of the install step). */
  switched: boolean
}

export interface MockDb {
  /** The layout of the stored state; another number starts over. */
  version: number
  /** Virtual time runs this many times faster than the clock. */
  speed: number
  access: Access
  manager: { version: string; supportedImages: string }
  /** The version built into the package: what an install pulls when GitHub can't be asked. */
  defaultImage: { version: string; sizeBytes: number }
  /** How GitHub answers the update check: as asked, not reached, rate limited, or not before a minute. */
  github: 'ok' | 'down' | 'limited' | 'slow'
  /** GitHub's releases of the service as the manager keeps them (what an install chooses from). */
  serviceReleases: ServiceRelease[]
  /** A release another check brings in just as the install is asked for: the choice changes under the page. */
  arriving: ServiceRelease | null
  installed: boolean
  container: Container | null
  config: Config | null
  previous: Config | null
  /** Why `previous` is kept: a removed container, or an install that did not finish. */
  previousKind: 'removed' | 'failed' | null
  /** Folders that hold Vault for iCloud data (reinstall), with the version that wrote it. */
  existingData: Record<string, string>
  setupCode: string | null
  updates: Updates
  jobs: MockJob[]
  /** The QTS session ends at this time (ms), for a session that runs out while the page is open. */
  expiresAt: number | null
  /** Upgrade everything: the service step still to start after the package. */
  plan: { id: string; service: string } | null
  failures: Failures
  /** Ports in use on the NAS, besides the container's own. */
  ports: Record<number, { kind: 'qts' | 'container' | 'process'; name: string | null }>
  /** The NAS's interfaces an own address can be on. */
  networks: NetworkInterface[]
  /** Who has an address on the home network: another container (name) or a device (MAC address). */
  addresses: Record<string, { container: string } | { mac: string }>
  /** The NAS cannot ask the network who has an address. */
  probeBroken: boolean
  /** The MAC address a new own address gets. */
  mac: string
  /** DHCP: the address the router gave, since when, and the one before it until the page has shown it. */
  lease: { ip: string; since: number; moved: { from: string; at: number } | null } | null
  /** What the NAS's resolver answers: a name's addresses, or `slow` for one that does not answer in time. */
  dns: Record<string, string[] | 'slow'>
  folders: Record<string, string[]>
  freeBytes: Record<string, number>
  users: NasUser[]
  logs: LogLine[]
  nextId: number
}

export const setupCode = '7KQ2-RM9X-HN3S'
const imageDigest =
  'ghcr.io/ctsite/icloud-vault@sha256:4f1c9a07d2b84e65c3a1f0d9b7e2c4a6158d3e9f0b7c2a4d6e8f1a3c5b7d9e07a'

export const mockMac = '02:42:5e:7a:21:0c'

export const defaultConfig: Config = {
  folders: {
    data: '/share/Container/icloud-vault/data',
    cache: '/share/Container/icloud-vault/cache',
    photos: [{ host: '/share/Photos/iCloud', container: '/icloud' }],
    certificates: '',
    extra: [],
  },
  network: {
    mode: 'nas',
    iface: 'bond0',
    ip: '',
    mac: mockMac,
    httpPort: 8484,
    httpsPort: 8485,
    nasHttpPort: 8484,
    nasHttpsPort: 8485,
    domain: '',
  },
  user: { name: 'photos', uid: 1001, gid: 100 },
}

/** The NAS's one network: a virtual switch on two adapters. */
export function mockNetworks(): NetworkInterface[] {
  return [
    {
      iface: 'bond0',
      name: 'Adapter 1+2',
      switchName: 'Virtual Switch 1',
      subnet: '192.168.1.0/24',
      gateway: '192.168.1.1',
      nasAddress: '192.168.1.20',
      first: '192.168.1.1',
      last: '192.168.1.254',
      default: true,
    },
  ]
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

const minute = 60_000

/** Today at a local time: the mock's "last checked" and log times read naturally. */
export function todayAt(hours: number, minutes: number, seconds = 0): number {
  const date = new Date()
  date.setHours(hours, minutes, seconds, 0)
  return date.getTime()
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function folderTree(): Record<string, string[]> {
  return {
    '/share': ['Container', 'Multimedia', 'Photos', 'Public', 'Web', 'Archive'],
    '/share/Container': ['icloud-vault', 'container-station-data', 'homebridge'],
    '/share/Container/icloud-vault': ['cache', 'data'],
    '/share/Container/icloud-vault/cache': [],
    '/share/Container/icloud-vault/data': [],
    '/share/Container/homebridge': [],
    '/share/Container/container-station-data': [],
    '/share/Multimedia': ['Movies', 'Music'],
    '/share/Multimedia/Movies': [],
    '/share/Multimedia/Music': [],
    '/share/Photos': ['Family albums', 'iCloud', 'Scanned prints'],
    '/share/Photos/Family albums': [],
    '/share/Photos/iCloud': [],
    '/share/Photos/Scanned prints': ['1998', '2004'],
    '/share/Photos/Scanned prints/1998': [],
    '/share/Photos/Scanned prints/2004': [],
    '/share/Public': ['scan-inbox'],
    '/share/Public/scan-inbox': [],
    '/share/Web': ['certs'],
    '/share/Web/certs': ['photos.example.com'],
    '/share/Web/certs/photos.example.com': [],
    '/share/Archive': ['iCloud', 'Backups'],
    '/share/Archive/iCloud': [],
    '/share/Archive/Backups': [],
  }
}

function users(): NasUser[] {
  return [
    { name: 'admin', uid: 0, gid: 0, group: 'administrators', admin: true },
    { name: 'photos', uid: 1001, gid: 100, group: 'everyone', admin: false },
    { name: 'ming', uid: 1002, gid: 100, group: 'everyone', admin: false },
    { name: 'meiling', uid: 1003, gid: 100, group: 'everyone', admin: false },
  ]
}

/** The service's own log lines (raw English text, as Docker keeps them). */
export function serviceLog(
  startedAt: number,
  version: string,
  port: number,
  withSetup: boolean,
): LogLine[] {
  const at = (seconds: number) => iso(startedAt + seconds * 1000)
  const lines: LogLine[] = [
    {
      time: at(0),
      level: 'info',
      text: `Vault for iCloud ${version} starting (data /data, cache /cache)`,
    },
    { time: at(1), level: 'info', text: 'Database schema is up to date' },
    { time: at(1), level: 'info', text: `Listening on http://0.0.0.0:${port}` },
  ]
  if (withSetup) {
    lines.push(
      { time: at(17), level: 'info', text: `first-run setup code: ${setupCode}` },
      { time: at(18), level: 'info', text: 'Waiting for the first administrator' },
    )
  } else {
    lines.push(
      {
        time: at(20),
        level: 'info',
        text: "Ming's iCloud: resuming the sync where it stopped (31 / 50)",
      },
      { time: at(54), level: 'info', text: "Ming's iCloud: sync finished, 50 new items" },
      { time: at(600), level: 'info', text: 'Checked for updates: none' },
      { time: at(2400), level: 'info', text: 'ming signed in from 192.168.1.35' },
      {
        time: at(3600),
        level: 'error',
        text: "Dad's iCloud: could not write to the backup folder: no space left on the device (2.1 GB free)",
      },
      {
        time: at(3600),
        level: 'warn',
        text: "Dad's iCloud: 5 failures in a row; syncing paused, administrators notified",
      },
    )
  }
  return lines
}

function container(version: string, startedAt: number): Container {
  return {
    name: 'icloud-vault',
    id: 'b190e2fb6016',
    daemon: 'system-docker',
    status: 'running',
    startedAt: iso(startedAt),
    finishedAt: null,
    exitCode: null,
    restartCount: 0,
    version,
    image: imageDigest,
    hostname: 'icloud-vault',
  }
}

export function upToDate(
  current: { package: string; service: string },
  checkedAt: number,
): Updates {
  return {
    checkedAt: iso(checkedAt),
    error: null,
    package: { current: current.package, available: null },
    service: { current: current.service, available: null },
  }
}

/** A release of the service on GitHub, as the manager keeps it. */
export function serviceRelease(
  version: string,
  requiresPackage: string | null = null,
  sizeBytes = 208_000_000,
): ServiceRelease {
  return {
    version,
    publishedAt: '2026-11-20T08:00:00Z',
    notesUrl: `https://github.com/ctsite/icloud-vault/releases/tag/v${version}`,
    image: `ghcr.io/ctsite/icloud-vault@sha256:${releaseDigests[version] ?? releaseDigests['1.3.2']}`,
    sizeBytes,
    requiresPackage,
  }
}

const releaseDigests: Record<string, string> = {
  '1.3.2': '96ad41261ab9e927287e8d3916488e18b6205209457b476579fbc666b8dfc821',
  '1.3.3': '74318d5df512833ff1cbb28c474e4d062ffeacea3b6c9c3767277d4a4d5f035f',
  '1.3.4': 'e9a32891c57d6e5c133a5c27357a067889e27170b494a33dd1b9b1b8a340b91a',
  '1.3.5': '15a01a5d8b752d26351d097e1976a057c79332c0e56ac2d8c91ed29c3e1bc14e',
  '1.4.0': '28d3d47d52e4cb3897959345bdef00fadac3aff4bc8a60a12e4dd66cc76ff378',
}

export const releases = {
  package: {
    version: '1.2.0',
    publishedAt: '2026-11-20T08:00:00Z',
    notesUrl: 'https://github.com/ctsite/icloud-vault-qnap/releases/tag/v1.2.0',
    fileName: 'icloud-vault-qnap_1.2.0_x86_64.qpkg',
    sizeBytes: 2_100_000,
    sha256: '9c41e2f07a5d3b18c6e94a2f0d7b31c58e6a9f2d4b07c13e5a8f6d2c9b1b7d05a',
  },
  service: {
    version: '1.4.0',
    publishedAt: '2026-11-20T08:00:00Z',
    notesUrl: 'https://github.com/ctsite/icloud-vault/releases/tag/v1.4.0',
    image:
      'ghcr.io/ctsite/icloud-vault@sha256:7be1d04c9e2a5f3816c0d7b94e2a6f1c38d5e0b9a7c4f2e1d6b3a8c5f0e9d214',
    sizeBytes: 206_000_000,
    requiresPackage: '1.2.0',
  },
}

export function createDb(scenario: Scenario): MockDb {
  const now = Date.now()
  const base: MockDb = {
    version: 5,
    speed: __MOCK_SPEED__,
    access: 'ok',
    manager: { version: '1.1.0', supportedImages: '>=1.0.0, <1.4.0' },
    defaultImage: { version: '1.3.2', sizeBytes: 210_000_000 },
    github: 'ok',
    // 1.4.0 needs a newer package: an install pulls 1.3.2, by digest.
    serviceReleases: [
      serviceRelease('1.4.0', '1.2.0', 206_000_000),
      serviceRelease('1.3.2', null, 210_000_000),
    ],
    arriving: null,
    installed: false,
    container: null,
    config: null,
    previous: null,
    previousKind: null,
    existingData: {},
    setupCode: null,
    updates: upToDate({ package: '1.1.0', service: '1.3.2' }, now - 2 * minute),
    jobs: [],
    expiresAt: null,
    plan: null,
    failures: {},
    ports: {
      80: { kind: 'qts', name: 'QTS' },
      443: { kind: 'qts', name: 'QTS' },
      8080: { kind: 'qts', name: 'QTS' },
      8081: { kind: 'qts', name: 'QTS' },
      8581: { kind: 'container', name: 'homebridge' },
      5000: { kind: 'process', name: 'Plex Media Server' },
    },
    networks: mockNetworks(),
    addresses: {
      '192.168.1.30': { container: 'homebridge' },
      '192.168.1.40': { mac: 'a4:83:e7:12:9c:01' },
    },
    probeBroken: false,
    mac: mockMac,
    lease: null,
    dns: {
      'photos.example.com': ['192.168.1.20'],
      'nas.example.com': ['192.168.1.20'],
      'vault.example.com': ['192.168.1.50'],
      'album.example.com': ['192.168.1.8'],
      'slow.example.com': 'slow',
    },
    folders: folderTree(),
    freeBytes: {
      '/share/Container': 2_540_000_000_000,
      '/share/Multimedia': 2_540_000_000_000,
      '/share/Photos': 2_540_000_000_000,
      '/share/Public': 2_540_000_000_000,
      '/share/Web': 2_540_000_000_000,
      '/share/Archive': 7_810_000_000_000,
    },
    users: users(),
    logs: [],
    nextId: 1,
  }
  switch (scenario) {
    case 'fresh':
      base.folders['/share/Container'] = ['container-station-data', 'homebridge']
      delete base.folders['/share/Container/icloud-vault']
      // A package just installed has never asked GitHub.
      base.updates.checkedAt = null
      return base
    case 'reinstall':
      base.previous = copy(defaultConfig)
      base.previousKind = 'removed'
      base.existingData[defaultConfig.folders.data] = '1.3.2'
      return base
    case 'running': {
      const started = now - 5 * minute
      base.installed = true
      base.config = copy(defaultConfig)
      base.container = container('1.3.2', started)
      base.setupCode = setupCode
      base.logs = serviceLog(started, '1.3.2', 8484, true)
      base.updates = {
        checkedAt: iso(now - 2 * minute),
        error: null,
        package: { current: '1.1.0', available: copy(releases.package) },
        service: { current: '1.3.2', available: copy(releases.service) },
      }
      return base
    }
    case 'ready': {
      const started = now - 3 * 24 * 60 * minute - 4 * 60 * minute
      base.installed = true
      base.config = copy(defaultConfig)
      base.container = container('1.3.2', started)
      base.logs = serviceLog(started, '1.3.2', 8484, false)
      return base
    }
  }
}

const storageKey = 'icloud-vault-qnap.mock'

export function saveDb(db: MockDb): void {
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(db))
  } catch {
    // Without storage the state lasts until the page reloads.
  }
}

export function loadDb(fallback: Scenario): MockDb {
  try {
    const text = window.sessionStorage.getItem(storageKey)
    if (text) {
      const db = JSON.parse(text) as MockDb
      if (db.version === 5) return db
    }
  } catch {
    // Start over below.
  }
  return createDb(fallback)
}

export { copy, iso, imageDigest }
