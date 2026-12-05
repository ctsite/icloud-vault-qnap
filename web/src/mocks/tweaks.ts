/**
 * Tweaks change a fresh scenario for a screenshot or a test:
 * `?mock=running&tweak=job-rolled-back` in the browser,
 * `open(page, '', 'running', 'job-rolled-back')` in Playwright. A job tweak
 * holds a job at one moment (`frozenAt`), so the screen always looks the same.
 */
import { copy, defaultConfig, iso, releases, serviceRelease, upToDate, type MockDb } from './db'
import { failureKey, startJob, totalMs } from './sim'

import type { Config, JobKind } from '@/api/types'

/** The config with the NAS's port of the website changed (the apply the held jobs show). */
function withNasPort(config: Config, port: number): Config {
  const next = copy(config)
  next.network.nasHttpPort = port
  return next
}

/** The config with an address of its own: fixed (`ip`) or from the router (''). */
function withOwnAddress(config: Config, ip: string): Config {
  const next = copy(config)
  next.network = {
    ...next.network,
    mode: 'own',
    iface: 'bond0',
    ip,
    httpPort: 80,
    httpsPort: 443,
    nasHttpPort: null,
    nasHttpsPort: null,
  }
  return next
}

/** 10:23:12 in Taipei, where the end-to-end tests run: the times of held jobs read as in the designs. */
const heldStart = Date.parse('2026-11-24T02:23:12Z')

function holdUpgrade(db: MockDb, at: number | 'end', origin: 'page' | 'service' = 'page') {
  const job = startJob(db, {
    kind: 'upgrade',
    origin,
    from: '1.3.2',
    to: '1.4.0',
    plan: origin === 'page' ? { id: 'p0001', step: 2, of: 2, next: null } : null,
    startedAt: heldStart,
  })
  job.frozenAt = at === 'end' ? totalMs(job) : at
  return job
}

function holdPackage(db: MockDb, at: number | 'end') {
  const job = startJob(db, {
    kind: 'package_upgrade',
    from: '1.1.0',
    to: '1.2.0',
    plan: { id: 'p0001', step: 1, of: 2, next: { kind: 'upgrade', to: '1.4.0' } },
    startedAt: heldStart,
  })
  job.frozenAt = at === 'end' ? totalMs(job) : at
  return job
}

export const tweaks: Record<string, (db: MockDb) => void> = {
  // Updates
  'up-to-date': (db) => {
    db.updates = upToDate(
      { package: db.manager.version, service: db.container?.version ?? '1.3.2' },
      Date.now() - 120_000,
    )
  },
  'service-update': (db) => {
    db.updates.package.available = null
    db.updates.service.available = { ...copy(releases.service), requiresPackage: null }
    db.manager.supportedImages = '>=1.0.0, <1.5.0'
  },
  'package-update': (db) => {
    db.updates.package.available = copy(releases.package)
    db.updates.service.available = null
  },
  'both-updates': (db) => {
    db.updates.package.available = copy(releases.package)
    db.updates.service.available = { ...copy(releases.service), requiresPackage: null }
    db.manager.supportedImages = '>=1.0.0, <1.5.0'
  },
  'check-failed': (db) => {
    db.failures.check = true
    db.updates.error = { key: 'GitHub could not be reached' }
    db.updates.checkedAt = iso(Date.now() - 26 * 3_600_000)
  },
  'never-checked': (db) => {
    db.updates = upToDate(
      { package: db.manager.version, service: db.container?.version ?? '1.3.2' },
      0,
    )
    db.updates.checkedAt = null
  },
  // What an install pulls (the package runs >=1.0.0, <1.4.0 and is 1.1.0; 1.3.2 is built in)
  'install-newest-fits': (db) => {
    db.serviceReleases = [
      serviceRelease('1.4.0', '1.2.0'),
      serviceRelease('1.3.4', null, 212_000_000),
      serviceRelease('1.3.2'),
    ]
  },
  'install-newest-out-of-range': (db) => {
    db.serviceReleases = [serviceRelease('1.4.0'), serviceRelease('1.3.3'), serviceRelease('1.3.2')]
  },
  'install-needs-package': (db) => {
    db.serviceReleases = [
      serviceRelease('1.3.5', '1.2.0'),
      serviceRelease('1.3.3'),
      serviceRelease('1.3.2'),
    ]
  },
  'install-none-fits': (db) => {
    db.serviceReleases = [serviceRelease('1.4.0'), serviceRelease('1.3.5', '1.2.0')]
  },
  'install-version-changes': (db) => {
    db.arriving = serviceRelease('1.3.4', null, 212_000_000)
  },
  'install-github-down': (db) => {
    db.github = 'down'
  },
  'install-rate-limited': (db) => {
    db.github = 'limited'
  },
  'install-checking': (db) => {
    db.github = 'slow'
  },
  'install-data-newer': (db) => {
    db.existingData[defaultConfig.folders.data] = '1.3.5'
  },
  // The website
  'setup-done': (db) => {
    db.setupCode = null
  },
  // The container
  stopped: (db) => {
    if (!db.container) return
    db.container.status = 'stopped'
    db.container.exitCode = 0
    db.container.finishedAt = iso(Date.now() - 600_000)
  },
  exited: (db) => {
    if (!db.container) return
    db.container.status = 'exited'
    db.container.exitCode = 137
    db.container.finishedAt = iso(Date.now() - 300_000)
    db.logs.push({
      time: iso(Date.now() - 300_000),
      level: 'error',
      text: 'Killed: out of memory (RSS 1.9 GB, limit 2 GB)',
    })
  },
  starting: (db) => {
    if (db.container) db.container.status = 'starting'
  },
  unhealthy: (db) => {
    if (!db.container) return
    db.container.status = 'unhealthy'
    db.logs.push({
      time: iso(Date.now() - 60_000),
      level: 'error',
      text: 'Health check: GET /api/v1/health timed out after 10 s',
    })
  },
  restarting: (db) => {
    if (!db.container) return
    db.container.status = 'restarting'
    db.container.restartCount = 7
    db.container.exitCode = 1
  },
  'long-paths': (db) => {
    if (!db.config) return
    db.config.folders.photos.push({
      host: '/share/Archive/iCloud/Family members with a very long folder name',
      container: '/icloud2',
    })
  },
  // Held jobs (screenshots)
  'job-upgrading': (db) => {
    holdUpgrade(db, (38 + 2 + 18) * 1000)
  },
  'job-upgrade-downloading': (db) => {
    holdUpgrade(db, 14_000)
  },
  'job-upgrade-done': (db) => {
    const job = holdUpgrade(db, 'end')
    job.applied = true
    job.result = {
      version: '1.4.0',
      restartedAt: iso(heldStart + 108_000),
      downtimeSeconds: 108,
    }
    if (db.container) db.container.version = '1.4.0'
    db.updates = upToDate({ package: '1.2.0', service: '1.4.0' }, Date.now() - 120_000)
    db.manager.version = '1.2.0'
  },
  'job-rolled-back': (db) => {
    db.failures.upgrade = 'out_of_memory'
    db.manager.version = '1.2.0'
    db.updates.package = { current: '1.2.0', available: null }
    holdUpgrade(db, 'end').applied = true
  },
  'job-health-timeout': (db) => {
    db.failures.upgrade = 'health_timeout'
    holdUpgrade(db, 'end').applied = true
  },
  'job-upgrade-failed': (db) => {
    db.failures.upgrade = 'download_failed'
    holdUpgrade(db, 'end').applied = true
  },
  'job-service-waiting': (db) => {
    holdUpgrade(db, 41_000, 'service')
  },
  'job-package-upgrading': (db) => {
    holdPackage(db, 4_000 + 11_000)
  },
  'job-package-checksum': (db) => {
    db.failures.package = 'checksum_mismatch'
    holdPackage(db, 'end').applied = true
  },
  'job-package-refused': (db) => {
    db.failures.package = 'signature_refused'
    holdPackage(db, 'end').applied = true
  },
  'job-installing': (db) => {
    const job = startJob(db, {
      kind: 'install',
      config: db.previous ?? copy(defaultConfig),
      startedAt: heldStart,
    })
    job.frozenAt = 1000 + 21_000
  },
  'job-install-failed': (db) => {
    db.failures.install = 'port_in_use'
    const job = startJob(db, {
      kind: 'install',
      config: db.previous ?? copy(defaultConfig),
      startedAt: heldStart,
    })
    job.frozenAt = totalMs(job)
    job.applied = true
    db.previous = job.config
    db.previousKind = 'failed'
  },
  'job-applying': (db) => {
    if (!db.config) return
    const job = startJob(db, {
      kind: 'apply',
      config: withOwnAddress(db.config, '192.168.1.50'),
      startedAt: heldStart,
    })
    job.frozenAt = 4_000 + 6_000
  },
  'job-apply-rolled-back': (db) => {
    if (!db.config) return
    db.failures.apply = 'health_timeout'
    const job = startJob(db, {
      kind: 'apply',
      config: withOwnAddress(db.config, '192.168.1.50'),
      startedAt: heldStart,
    })
    job.frozenAt = totalMs(job)
    job.applied = true
  },
  'job-apply-done': (db) => {
    if (!db.config) return
    const config = withOwnAddress(db.config, '192.168.1.50')
    const job = startJob(db, { kind: 'apply', config, startedAt: heldStart })
    job.frozenAt = totalMs(job)
    job.applied = true
    job.result = { changed: ['network'], restartedAt: iso(heldStart + 31_000), downtimeSeconds: 31 }
    db.config = config
  },
  'job-apply-taken': (db) => {
    if (!db.config) return
    db.failures.apply = 'address_in_use'
    const job = startJob(db, {
      kind: 'apply',
      config: withOwnAddress(db.config, '192.168.1.40'),
      startedAt: heldStart,
    })
    job.frozenAt = totalMs(job)
    job.applied = true
  },
  'job-ports': (db) => {
    if (!db.config) return
    const from = {
      httpPort: 8484,
      httpsPort: 8485,
      nasHttpPort: 8484,
      nasHttpsPort: 8485,
    }
    const to = { ...from, httpsPort: 9443, nasHttpsPort: 9443 }
    const job = startJob(db, {
      kind: 'ports',
      origin: 'service',
      ports: { from, to },
      startedAt: heldStart,
    })
    job.frozenAt = 6_000 + 2_000 + 2_000 + 9_000
  },
  'job-install-dhcp': (db) => {
    const job = startJob(db, {
      kind: 'install',
      config: withOwnAddress(db.previous ?? copy(defaultConfig), ''),
      startedAt: heldStart,
    })
    job.frozenAt = 1000 + 38_000 + 2_000 + 18_000
  },
  'job-install-no-address': (db) => {
    db.failures.install = 'address_timeout'
    const config = withOwnAddress(db.previous ?? copy(defaultConfig), '')
    const job = startJob(db, { kind: 'install', config, startedAt: heldStart })
    job.frozenAt = totalMs(job)
    job.applied = true
    db.previous = config
    db.previousKind = 'failed'
  },
  // The network
  'own-fixed': (db) => {
    if (db.config) db.config = withOwnAddress(db.config, '192.168.1.50')
  },
  'own-dhcp': (db) => {
    if (!db.config) return
    db.config = withOwnAddress(db.config, '')
    db.lease = { ip: '192.168.1.57', since: Date.parse('2026-11-24T02:16:40Z'), moved: null }
  },
  moved: (db) => {
    if (!db.config) return
    db.config = withOwnAddress(db.config, '')
    db.lease = {
      ip: '192.168.1.57',
      since: Date.now() - 3 * 3_600_000,
      moved: { from: '192.168.1.48', at: Date.now() - 3 * 3_600_000 },
    }
  },
  mapped: (db) => {
    if (db.config) db.config.network.nasHttpsPort = 9443
  },
  'more-folders': (db) => {
    if (!db.config) return
    db.config.folders.certificates = '/share/Web/certs/photos.example.com'
    db.config.folders.extra = [
      { host: '/share/Public/scan-inbox', container: '/mnt/scan-inbox', readOnly: true },
    ]
  },
  // The domain name (set after the network's tweak, so it points to the address the website has then)
  domain: (db) => {
    const n = db.config?.network
    if (!n) return
    n.domain = 'photos.example.com'
    const own = n.ip !== '' ? n.ip : (db.lease?.ip ?? '192.168.1.57')
    const at = n.mode === 'own' ? own : '192.168.1.20'
    db.dns['photos.example.com'] = [at]
  },
  'domain-elsewhere': (db) => {
    if (!db.config) return
    db.config.network.domain = 'photos.example.com'
    db.dns['photos.example.com'] = ['192.168.1.8']
  },
  'domain-missing': (db) => {
    if (!db.config) return
    db.config.network.domain = 'photos.example.com'
    delete db.dns['photos.example.com']
  },
  'domain-slow': (db) => {
    if (!db.config) return
    db.config.network.domain = 'photos.example.com'
    db.dns['photos.example.com'] = 'slow'
  },
  'domain-long': (db) => {
    if (!db.config) return
    const name = 'family-photo-album.living-room-nas.home.example.com'
    db.config.network.domain = name
    db.dns[name] = ['192.168.1.20']
  },
  'no-networks': (db) => {
    db.networks = []
  },
  'probe-broken': (db) => {
    db.probeBroken = true
  },
  'job-cancelled': (db) => {
    db.failures.cancel = true
    holdUpgrade(db, 'end', 'service').applied = true
  },
  'service-blocked': (db) => {
    db.updates.package.available = null
    db.updates.service.available = { ...copy(releases.service), requiresPackage: '1.3.0' }
  },
  /** The website starts an upgrade two seconds after the page opens (the page has not seen it yet). */
  'website-upgrade-soon': (db) => {
    startJob(db, {
      kind: 'upgrade',
      origin: 'service',
      from: '1.3.2',
      to: '1.4.0',
      startedAt: Date.now() + 2000,
    })
  },
  /** The QTS session ends three seconds after the page opens. */
  'expires-soon': (db) => {
    db.expiresAt = Date.now() + 3000
  },
  // Failures for flows
  'fail-download': (db) => {
    db.failures.upgrade = 'download_failed'
    db.failures.install = 'download_failed'
  },
  'fail-health': (db) => {
    db.failures.upgrade = 'health_timeout'
    db.failures.install = 'health_timeout'
  },
  'fail-memory': (db) => {
    db.failures.upgrade = 'out_of_memory'
  },
  'fail-install-port': (db) => {
    db.failures.install = 'port_in_use'
  },
  'fail-checksum': (db) => {
    db.failures.package = 'checksum_mismatch'
  },
  'fail-signature': (db) => {
    db.failures.package = 'signature_refused'
  },
  'fail-start': (db) => {
    db.failures.start = 'exited'
  },
  'fail-apply': (db) => {
    db.failures.apply = 'health_timeout'
  },
  'fail-check': (db) => {
    db.failures.check = true
  },
  'port-8090-taken': (db) => {
    db.ports[8090] = { kind: 'container', name: 'media-server' }
  },
  slow: (db) => {
    db.speed = 4
  },
  // Access
  expired: (db) => {
    db.access = 'expired'
  },
  'not-admin': (db) => {
    db.access = 'not_admin'
  },
  'docker-down': (db) => {
    db.access = 'docker_down'
  },
  'qts-down': (db) => {
    db.access = 'qts_down'
  },
  offline: (db) => {
    db.access = 'offline'
  },
}

const heldKinds: Record<string, JobKind> = {
  install: 'install',
  ports: 'ports',
  upgrade: 'upgrade',
  package: 'package_upgrade',
  apply: 'apply',
  start: 'start',
  stop: 'stop',
  restart: 'restart',
  remove: 'remove',
}

/**
 * `held-<kind>-<reason>`: a job of that kind held at its end, failed for
 * that reason (`held-install-disk_full`, `held-start-exited`), or held while
 * it runs (`held-stop-running`).
 */
function holdJob(db: MockDb, name: string): boolean {
  const match = /^held-(\w+)-(\w+)$/.exec(name)
  const kind = match?.[1] ? heldKinds[match[1]] : undefined
  const reason = match?.[2]
  if (!kind || !reason) return false
  if (reason !== 'running') {
    ;(db.failures as Record<string, unknown>)[failureKey[kind]] = reason
  }
  const upgrade = kind === 'upgrade' || kind === 'package_upgrade'
  const from = { httpPort: 8484, httpsPort: 8485, nasHttpPort: 8484, nasHttpsPort: 8485 }
  const job = startJob(db, {
    kind,
    origin: kind === 'ports' ? 'service' : 'page',
    ports: kind === 'ports' ? { from, to: { ...from, httpsPort: 9443, nasHttpsPort: 9443 } } : null,
    from: kind === 'package_upgrade' ? '1.1.0' : upgrade ? '1.3.2' : null,
    to: kind === 'package_upgrade' ? '1.2.0' : upgrade ? '1.4.0' : null,
    config:
      kind === 'install'
        ? (db.previous ?? copy(defaultConfig))
        : kind === 'apply' && db.config
          ? withNasPort(db.config, 8090)
          : null,
    startedAt: heldStart,
  })
  job.frozenAt = reason === 'running' ? Math.min(1500, totalMs(job) / 2) : totalMs(job)
  // Held at the end: what it did to the rest is part of the scenario already.
  if (reason !== 'running') job.applied = true
  if (reason !== 'running' && kind === 'install') {
    db.previous = job.config
    db.previousKind = 'failed'
  }
  return true
}

export function applyTweaks(db: MockDb, names: readonly string[]): void {
  for (const name of names) {
    if (holdJob(db, name)) continue
    const tweak = tweaks[name]
    if (!tweak) throw new Error(`unknown mock tweak ${name}`)
    tweak(db)
  }
}
