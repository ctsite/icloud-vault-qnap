/**
 * Jobs in the mock: each is a script of steps with virtual durations, and
 * what a poll sees is a function of the time since it started (times the
 * mock's speed). So a job goes on while the page reloads, and a held job
 * (`frozenAt`) always looks the same in a screenshot.
 */
import { installImage } from './choice'
import {
  copy,
  defaultConfig,
  iso,
  releases,
  serviceLog,
  setupCode,
  type LogSpec,
  type MockDb,
  type MockJob,
  type ScriptStep,
} from './db'

import { msg } from '@/api/messages'
import type {
  Change,
  Config,
  Failure,
  ImageInfo,
  Job,
  JobKind,
  JobLogEntry,
  JobPlan,
  JobStep,
  Msg,
  Ports,
} from '@/api/types'
import { hostnameFor } from '@/lib/network'

const s = 1000

function m(key: string, args?: Msg['args']): Msg {
  return args ? { key, args } : { key }
}

function say(key: string, args?: Msg['args']): LogSpec {
  return { msg: m(key, args) }
}

function failure(reason: Failure['reason'], extra: Partial<Failure> = {}): Failure {
  return {
    reason,
    seconds: null,
    freeBytes: null,
    exitCode: null,
    previous: null,
    detail: null,
    ...extra,
  }
}

interface Built {
  script: ScriptStep[]
  outcome: MockJob['outcome']
  failure: Failure | null
}

const healthLimit = 120

/** What the new container does when it starts: passes, or fails one of these ways. */
function verifySteps(
  reason: Failure['reason'] | undefined,
  rollback: { label: Msg; detail: Msg; log: LogSpec[] } | null,
  passSeconds = 41,
): { steps: ScriptStep[]; outcome: MockJob['outcome']; failure: Failure | null } {
  const verify: ScriptStep = {
    key: 'verify',
    label: m(msg('Make sure it works')),
    ms: passSeconds * s,
    progress: { kind: 'health', limit: healthLimit },
    detail: m(msg('Passed the health check in {seconds} seconds'), { seconds: passSeconds }),
    logStart: [say(msg('Started the new container; waiting for its health check'))],
    logEnd: [say(msg('Passed the health check'))],
  }
  if (!reason || !['health_timeout', 'out_of_memory', 'exited'].includes(reason)) {
    return { steps: [verify], outcome: 'succeeded', failure: null }
  }
  const failedDetail = m(msg('Did not pass the health check within {seconds} seconds'), {
    seconds: healthLimit,
  })
  const end: LogSpec[] =
    reason === 'out_of_memory'
      ? [
          say(msg('The new container stopped: out of memory')),
          say(msg('Last output of the new container:')),
          { raw: 'INFO  Updating the database schema (12 → 13), 48,210 items' },
          { raw: 'ERROR memory allocation of 268435456 bytes failed' },
        ]
      : reason === 'exited'
        ? [
            say(msg('The new container stopped with exit code {exitCode}'), { exitCode: 1 }),
            say(msg('Last output of the new container:')),
            { raw: 'ERROR /data/icloud-vault.db: database disk image is malformed' },
          ]
        : []
  verify.ms = (reason === 'health_timeout' ? healthLimit : 57) * s
  verify.fails = true
  verify.detail = failedDetail
  verify.logEnd = [
    ...end,
    say(msg('Did not pass the health check within {seconds} seconds'), { seconds: healthLimit }),
  ]
  const steps = [verify]
  if (rollback) {
    steps.push({
      key: 'rollback',
      label: rollback.label,
      ms: 11 * s,
      placeholder: { key: 'cleanup', label: m(msg('Remove the old container')) },
      detail: rollback.detail,
      logEnd: rollback.log,
    })
  }
  return {
    steps,
    outcome: rollback ? 'rolled_back' : 'failed',
    failure: failure(reason, {
      seconds: reason === 'health_timeout' ? healthLimit : null,
      freeBytes: reason === 'out_of_memory' ? 180_000_000 : null,
      exitCode: reason === 'exited' ? 1 : null,
    }),
  }
}

function downloadStep(image: string, sizeBytes: number, reason?: Failure['reason']): ScriptStep {
  const step: ScriptStep = {
    key: 'download',
    label: m(msg('Download Vault for iCloud')),
    ms: 38 * s,
    progress: { kind: 'bytes', totalBytes: sizeBytes },
    detail: m(msg('{sizeBytes}, {seconds} seconds'), { sizeBytes, seconds: 38 }),
    logStart: [say(msg('Downloading {image}'), { image })],
    logEnd: [say(msg('Downloaded {sizeBytes}'), { sizeBytes })],
  }
  if (reason === 'download_failed' || reason === 'disk_full') {
    step.ms = 9 * s
    step.fails = true
    step.detail = null
    step.logEnd = [
      say(msg('Could not download: {error}'), {
        error:
          reason === 'disk_full'
            ? 'write /var/lib/docker: no space left on device'
            : 'Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host',
      }),
    ]
  }
  return step
}

function pending(key: string, label: string): ScriptStep {
  return { key, label: m(label), ms: 0 }
}

/** DHCP: the router gives the address, about 40 seconds (or never). */
function addressStep(fails: boolean): ScriptStep {
  const step: ScriptStep = {
    key: 'address',
    label: m(msg('Get an address from the router')),
    ms: 38 * s,
    progress: { kind: 'address' },
    detail: m(msg('The router gave {address}'), { address: '192.168.1.57' }),
    logStart: [say(msg('Started the container; waiting for the router to give an address'))],
    logEnd: [say(msg('The router gave {address}'), { address: '192.168.1.57' })],
  }
  if (fails) {
    step.ms = 90 * s
    step.fails = true
    step.detail = m(msg('The router gave no address within {seconds} seconds'), { seconds: 90 })
    step.logEnd = [say(msg('The router gave no address within {seconds} seconds'), { seconds: 90 })]
  }
  return step
}

/** A failed install removes the container it made. */
function removedStep(): ScriptStep {
  return {
    key: 'remove',
    label: m(msg('Remove the container that did not start')),
    ms: 1 * s,
    detail: m(msg('The folders and the downloaded Vault for iCloud stay')),
    logEnd: [say(msg('Removed the container that did not start'))],
  }
}

function dhcp(config: Config | null | undefined): boolean {
  return config?.network.mode === 'own' && !config.network.ip.trim()
}

/** The network line of the create step's log. */
function networkLog(config: Config): LogSpec[] {
  if (config.network.mode !== 'own') return []
  const name = dhcp(config) ? 'qnet-dhcp-bond0-icv' : 'qnet-static-bond0-icv'
  return [say(msg('Using the network {name} ({network})'), { name, network: 'Adapter 1+2' })]
}

function upgradeScript(db: MockDb, from: string, to: string, origin: 'page' | 'service'): Built {
  const reason = db.failures.upgrade
  const image = releases.service.image
  const download = downloadStep(image, releases.service.sizeBytes, reason)
  if (download.fails) {
    return {
      script: [
        download,
        pending('create', msg('Create the new container')),
        pending('verify', msg('Make sure it works')),
        pending('cleanup', msg('Remove the old container')),
      ],
      outcome: 'failed',
      failure: failure(reason ?? 'download_failed', {
        freeBytes: reason === 'disk_full' ? 120_000_000 : null,
      }),
    }
  }
  const script: ScriptStep[] = [download]
  if (origin === 'service') {
    script.push({
      key: 'prepare',
      label: m(msg('Wait for Vault for iCloud to get ready')),
      ms: 6 * s,
      waits: true,
      detail: m(msg('Pausing syncs and backing up the database')),
      logStart: [
        say(msg('Waiting for Vault for iCloud to pause its syncs and back up its database')),
      ],
      logEnd: [say(msg('Vault for iCloud is ready; replacing the container'))],
    })
  }
  script.push({
    key: 'create',
    label: m(msg('Create the new container')),
    ms: 2 * s,
    detail: m(msg('Keeps the folders, network and run-as user')),
    logStart: [
      say(msg('Stopped the old container and kept it as {name}'), {
        name: 'icloud-vault-previous',
      }),
    ],
    logEnd: [
      say(msg('Copied the database to {fileName}'), { fileName: `icloud-vault-${from}.db` }),
      say(msg('Created the new container with the same settings ({version})'), { version: to }),
    ],
  })
  const verify = verifySteps(reason, {
    label: m(msg('Switch back to {version}'), { version: from }),
    detail: m(msg('The previous container is back and passed its health check')),
    log: [
      say(msg('Removed the new container and gave {name} its name back'), {
        name: 'icloud-vault-previous',
      }),
      say(msg('{version} passed its health check; switched back'), { version: from }),
    ],
  })
  script.push(...verify.steps)
  if (verify.outcome === 'succeeded') {
    script.push({
      key: 'cleanup',
      label: m(msg('Remove the old container')),
      ms: 1 * s,
      logEnd: [
        say(msg('Removed the old container {name}'), { name: 'icloud-vault-previous' }),
        say(msg('Removed the image of Vault for iCloud {version}'), { version: from }),
        say(msg('Done')),
      ],
    })
  } else if (verify.failure) {
    verify.failure.previous = from
  }
  return { script, outcome: verify.outcome, failure: verify.failure }
}

function packageScript(db: MockDb, to: string): Built {
  const reason = db.failures.package
  const release = releases.package
  const download: ScriptStep = {
    key: 'download',
    label: m(msg('Download the package')),
    ms: 3 * s,
    progress: { kind: 'bytes', totalBytes: release.sizeBytes },
    detail: m(msg('{fileName}, {sizeBytes}'), {
      fileName: release.fileName,
      sizeBytes: release.sizeBytes,
    }),
    logStart: [say(msg('Downloading {fileName}'), { fileName: release.fileName })],
    logEnd: [say(msg('Downloaded {sizeBytes}'), { sizeBytes: release.sizeBytes })],
  }
  const short = `${release.sha256.slice(0, 6)}…${release.sha256.slice(-6)}`
  const verify: ScriptStep = {
    key: 'verify',
    label: m(msg('Check the file')),
    ms: 1 * s,
    detail: m(msg('SHA-256 matches the one published on GitHub: {sha256}'), { sha256: short }),
    logEnd: [say(msg('SHA-256 matches the published checksum'))],
  }
  const install: ScriptStep = {
    key: 'install',
    label: m(msg('Install')),
    ms: 20 * s,
    progress: null,
    detail: m(msg('QTS installs it, about {seconds} seconds'), { seconds: 20 }),
    logStart: [say(msg('Handing the package to QTS'))],
    logEnd: [say(msg('QTS installed version {version}'), { version: to })],
  }
  const reload: ScriptStep = { key: 'reload', label: m(msg('Reload this page')), ms: 3 * s }
  if (reason === 'download_failed') {
    download.fails = true
    download.ms = 4 * s
    download.detail = null
    download.logEnd = [
      say(msg('Could not download: {error}'), {
        error:
          'Get "https://github.com/ctsite/icloud-vault-qnap/releases/download/v1.2.0/icloud-vault-qnap_1.2.0_x86_64.qpkg": connection reset by peer',
      }),
    ]
    return {
      script: [
        download,
        pending('verify', msg('Check the file')),
        pending('install', msg('Install')),
        pending('reload', msg('Reload this page')),
      ],
      outcome: 'failed',
      failure: failure('download_failed'),
    }
  }
  if (reason === 'checksum_mismatch') {
    verify.fails = true
    verify.detail = null
    verify.logEnd = [
      say(msg('SHA-256 does not match: expected {expected}, got {actual}'), {
        expected: short,
        actual: '5e07d1…a90c44',
      }),
    ]
    return {
      script: [
        download,
        verify,
        pending('install', msg('Install')),
        pending('reload', msg('Reload this page')),
      ],
      outcome: 'failed',
      failure: failure('checksum_mismatch'),
    }
  }
  if (reason === 'signature_refused' || reason === 'install_failed') {
    install.fails = true
    install.ms = 6 * s
    install.detail = null
    const error =
      reason === 'signature_refused'
        ? 'the package has no valid digital signature'
        : 'qpkg_cli returned 2: not enough space on the system volume'
    install.logEnd = [say(msg('QTS refused the package: {error}'), { error })]
    return {
      script: [download, verify, install, pending('reload', msg('Reload this page'))],
      outcome: 'failed',
      failure: failure(reason, {
        detail: m(msg('Something went wrong on the NAS: {error}'), { error }),
      }),
    }
  }
  return { script: [download, verify, install, reload], outcome: 'succeeded', failure: null }
}

function installScript(db: MockDb, config: Config, image: ImageInfo): Built {
  const reason = db.failures.install
  const missing = [
    config.folders.data,
    config.folders.cache,
    ...config.folders.photos.map((p) => p.host),
  ].filter((path) => !db.folders[path])
  const folders: ScriptStep = {
    key: 'folders',
    label: m(msg('Prepare the folders')),
    ms: 1 * s,
    detail: missing.length
      ? m(msg('Created {count} folders'), { count: missing.length })
      : m(msg('Folders are ready')),
    logStart: [say(msg('Installing Vault for iCloud {version}'), { version: image.version })],
    logEnd: missing.map((path) => say(msg('Created the folder {path}'), { path })),
  }
  const download = downloadStep(image.reference, image.sizeBytes || 210_000_000, reason)
  const later = [
    pending('create', msg('Create the container')),
    ...(dhcp(config) ? [pending('address', msg('Get an address from the router'))] : []),
    pending('verify', msg('Make sure it works')),
  ]
  if (download.fails) {
    return {
      script: [folders, download, ...later],
      outcome: 'failed',
      failure: failure(reason ?? 'download_failed'),
    }
  }
  const create: ScriptStep = {
    key: 'create',
    label: m(msg('Create the container')),
    ms: 2 * s,
    detail:
      config.network.mode === 'own'
        ? m(msg('On {network}, MAC address {mac}'), {
            network: 'Adapter 1+2',
            mac: config.network.mac,
          })
        : null,
    logStart: networkLog(config),
    logEnd: [say(msg('Created the container {name}'), { name: 'icloud-vault' })],
  }
  if (reason === 'port_in_use') {
    create.fails = true
    create.detail = null
    create.logEnd = [
      say(msg('Docker reported an error: {error}'), {
        error: `driver failed programming external connectivity: Bind for 0.0.0.0:${config.network.nasHttpPort ?? 8484} failed: port is already allocated`,
      }),
    ]
    return {
      script: [folders, download, create, ...later.slice(1)],
      outcome: 'failed',
      failure: failure('port_in_use', { port: config.network.nasHttpPort }),
    }
  }
  if (reason === 'address_in_use') {
    create.fails = true
    create.detail = null
    create.logEnd = [
      say(msg('A device answers at {address} (MAC address {mac})'), {
        address: config.network.ip,
        mac: 'a4:83:e7:12:9c:01',
      }),
    ]
    return {
      script: [folders, download, create, ...later.slice(1)],
      outcome: 'failed',
      failure: failure('address_in_use', { address: config.network.ip, mac: 'a4:83:e7:12:9c:01' }),
    }
  }
  const script = [folders, download, create]
  if (dhcp(config)) {
    const address = addressStep(reason === 'address_timeout')
    script.push(address)
    if (address.fails) {
      return {
        script: [...script, removedStep()],
        outcome: 'failed',
        failure: failure('address_timeout', { seconds: 90 }),
      }
    }
  }
  const verify = verifySteps(reason, null, 18)
  const last = verify.steps.at(-1)
  if (last && verify.outcome === 'succeeded')
    last.logEnd = [...(last.logEnd ?? []), say(msg('Done'))]
  script.push(...verify.steps)
  if (verify.outcome !== 'succeeded') script.push(removedStep())
  return { script, outcome: verify.outcome, failure: verify.failure }
}

/** Applying settings, or the ports the website asked for: recreate, roll back when it fails. */
function replaceScript(
  db: MockDb,
  kind: 'apply' | 'ports',
  config: Config | null,
  ports: Ports | null,
): Built {
  const reason = kind === 'apply' ? db.failures.apply : db.failures.ports
  const script: ScriptStep[] = []
  if (kind === 'ports' && ports) {
    script.push({
      key: 'check',
      label: m(msg('Check the new ports')),
      ms: 6 * s,
      waits: true,
      detail: m(msg('No program on the NAS uses {port}'), {
        port: ports.nasHttpsPort ?? ports.httpsPort,
      }),
      logStart: [
        say(msg('Vault for iCloud asked for new ports: website {http}, HTTPS {https}'), {
          http: ports.httpPort,
          https: ports.httpsPort,
        }),
      ],
      logEnd: [
        say(msg('Vault for iCloud paused its syncs; changing the ports')),
        say(msg('Checked {port}: free'), { port: ports.nasHttpsPort ?? ports.httpsPort }),
      ],
    })
  }
  const stop: ScriptStep = {
    key: 'stop',
    label: m(msg('Stop the current container and keep it aside')),
    ms: 2 * s,
    detail: m(msg('Kept as {name}'), { name: 'icloud-vault-previous' }),
    logStart: kind === 'apply' ? [say(msg('Applying the new settings'))] : [],
    logEnd: [
      say(msg('Stopped the old container and kept it as {name}'), {
        name: 'icloud-vault-previous',
      }),
    ],
  }
  if (reason === 'address_in_use' && config) {
    stop.fails = true
    stop.detail = null
    stop.logEnd = [
      say(msg('A device answers at {address} (MAC address {mac})'), {
        address: config.network.ip,
        mac: 'a4:83:e7:12:9c:01',
      }),
    ]
    return {
      script: [
        stop,
        pending('create', msg('Create the container with the new settings')),
        pending('verify', msg('Make sure it works')),
        pending('cleanup', msg('Remove the old container')),
      ],
      outcome: 'failed',
      failure: failure('address_in_use', { address: config.network.ip, mac: 'a4:83:e7:12:9c:01' }),
    }
  }
  const create: ScriptStep = {
    key: 'create',
    label:
      kind === 'apply'
        ? m(msg('Create the container with the new settings'))
        : m(msg('Create the container with the new ports')),
    ms: 2 * s,
    detail:
      kind === 'ports' && ports
        ? m(msg('Website {http}, HTTPS {https}'), { http: ports.httpPort, https: ports.httpsPort })
        : null,
    logStart: config ? networkLog(config) : [],
    logEnd: [say(msg('Created the container {name}'), { name: 'icloud-vault' })],
  }
  script.push(stop, create)
  const rollback = {
    label: m(msg('Switch back to the previous settings')),
    detail: m(msg('The previous settings are back')),
    log: [
      say(msg('Removed the new container and gave {name} its name back'), {
        name: 'icloud-vault-previous',
      }),
      say(msg('The previous settings passed the health check; switched back')),
    ],
  }
  if (dhcp(config)) {
    const address = addressStep(reason === 'address_timeout')
    script.push(address)
    if (address.fails) {
      script.push({
        key: 'rollback',
        label: rollback.label,
        ms: 11 * s,
        placeholder: { key: 'verify', label: m(msg('Make sure it works')) },
        detail: rollback.detail,
        logEnd: rollback.log,
      })
      return {
        script,
        outcome: 'rolled_back',
        failure: failure('address_timeout', { seconds: 90 }),
      }
    }
  }
  const verify = verifySteps(reason, rollback, 14)
  script.push(...verify.steps)
  if (verify.outcome === 'succeeded') {
    script.push({
      key: 'cleanup',
      label: m(msg('Remove the old container')),
      ms: 1 * s,
      logEnd: [
        say(msg('Removed the old container {name}'), { name: 'icloud-vault-previous' }),
        say(msg('Done')),
      ],
    })
  }
  return { script, outcome: verify.outcome, failure: verify.failure }
}

function simpleScript(kind: 'start' | 'stop' | 'restart' | 'remove'): Built {
  const stop: ScriptStep = {
    key: 'stop',
    label: m(msg('Stop the container')),
    ms: 3 * s,
    logEnd: [say(msg('Stopped the container'))],
  }
  switch (kind) {
    case 'start':
      return {
        script: [
          {
            key: 'start',
            label: m(msg('Start the container')),
            ms: 4 * s,
            logEnd: [say(msg('Started the container'))],
          },
        ],
        outcome: 'succeeded',
        failure: null,
      }
    case 'stop':
      return { script: [stop], outcome: 'succeeded', failure: null }
    case 'restart':
      return {
        script: [
          {
            key: 'restart',
            label: m(msg('Restart the container')),
            ms: 6 * s,
            logEnd: [say(msg('Restarted the container'))],
          },
        ],
        outcome: 'succeeded',
        failure: null,
      }
    case 'remove':
      return {
        script: [
          stop,
          {
            key: 'remove',
            label: m(msg('Remove the container')),
            ms: 1 * s,
            logEnd: [
              say(msg('Removed the container {name}; the folders were kept'), {
                name: 'icloud-vault',
              }),
            ],
          },
        ],
        outcome: 'succeeded',
        failure: null,
      }
  }
}

/** The failures a kind's own script acts out; any other reason goes through withOtherFailure. */
const scripted: Record<JobKind, readonly Failure['reason'][]> = {
  install: [
    'download_failed',
    'disk_full',
    'port_in_use',
    'address_in_use',
    'address_timeout',
    'health_timeout',
    'out_of_memory',
    'exited',
  ],
  upgrade: ['download_failed', 'disk_full', 'health_timeout', 'out_of_memory', 'exited'],
  package_upgrade: ['download_failed', 'checksum_mismatch', 'signature_refused', 'install_failed'],
  apply: ['health_timeout', 'out_of_memory', 'exited', 'address_in_use', 'address_timeout'],
  ports: ['health_timeout', 'out_of_memory', 'exited', 'address_timeout'],
  start: [],
  stop: [],
  restart: [],
  remove: [],
}

/** Which entry of `failures` a kind of job reads. */
export const failureKey: Record<JobKind, keyof MockDb['failures']> = {
  install: 'install',
  upgrade: 'upgrade',
  package_upgrade: 'package',
  apply: 'apply',
  ports: 'ports',
  start: 'start',
  stop: 'stop',
  restart: 'restart',
  remove: 'remove',
}

/** The step a failure happens at: where the work is done. */
function failingStep(kind: JobKind, reason: Failure['reason']): string {
  if (reason === 'folder_unwritable') return kind === 'install' ? 'folders' : 'create'
  if (reason === 'disk_full') return 'download'
  if (reason === 'exited') return kind === 'restart' ? 'restart' : 'start'
  switch (kind) {
    case 'package_upgrade':
      return reason === 'unknown' ? 'install' : 'download'
    case 'start':
    case 'stop':
    case 'restart':
    case 'remove':
      return kind === 'remove' ? 'remove' : kind
    default:
      return 'create'
  }
}

/**
 * A failure the kind's own script does not act out (Docker's errors, a
 * worker that died, a folder the user cannot write): the step where it
 * happens fails, later steps never run, and a settings change rolls back.
 */
function withOtherFailure(
  db: MockDb,
  kind: JobKind,
  built: Built,
  origin: 'page' | 'service',
  from: string | null,
): Built {
  if (kind === 'upgrade' && origin === 'service' && db.failures.cancel) {
    const index = built.script.findIndex((step) => step.key === 'prepare')
    const script = built.script.slice(0, index + 1).map((step) => ({ ...step }))
    const prepare = script[index]
    if (prepare) prepare.logEnd = [say(msg('Vault for iCloud cancelled the upgrade'))]
    for (const step of built.script.slice(index + 1)) {
      script.push({
        key: step.placeholder?.key ?? step.key,
        label: step.placeholder?.label ?? step.label,
        ms: 0,
      })
    }
    return { script, outcome: 'cancelled', failure: null }
  }
  const reason = db.failures[failureKey[kind]]
  if (!reason || typeof reason !== 'string' || scripted[kind].includes(reason)) return built
  const key = failingStep(kind, reason)
  let index = built.script.findIndex((step) => step.key === key)
  if (index < 0) index = Math.min(1, built.script.length - 1)
  const script = built.script.slice(0, index + 1).map((step) => ({ ...step }))
  const step = script[index]
  const error =
    reason === 'docker_error'
      ? 'Error response from daemon: container icloud-vault: driver failed to set up the network'
      : reason === 'folder_unwritable'
        ? 'open /share/Photos/iCloud/.icloud-vault-test: permission denied'
        : reason === 'disk_full'
          ? 'write /var/lib/docker: no space left on device'
          : 'the background task stopped unexpectedly'
  if (step) {
    step.fails = true
    step.ms = Math.max(step.ms, 2 * s)
    step.detail = null
    step.progress = null
    step.logEnd =
      reason === 'exited'
        ? [
            kind === 'start' || kind === 'restart'
              ? say(msg('The container stopped with exit code {exitCode}'), { exitCode: 3 })
              : say(msg('The new container stopped with exit code {exitCode}'), { exitCode: 3 }),
            say(
              kind === 'start' || kind === 'restart'
                ? msg('Last output of the container:')
                : msg('Last output of the new container:'),
            ),
            { raw: 'ERROR /icloud is not writable by uid 1001' },
          ]
        : [say(msg('Something went wrong on the NAS: {error}'), { error })]
  }
  for (const later of built.script.slice(index + 1)) {
    if (later.key === 'rollback') continue
    script.push({
      key: later.placeholder?.key ?? later.key,
      label: later.placeholder?.label ?? later.label,
      ms: 0,
    })
  }
  let outcome: MockJob['outcome'] = 'failed'
  // The old container was stopped already: the manager puts it back.
  if (kind === 'upgrade' && key === 'create' && from) {
    script.splice(script.length - 1, 1, {
      key: 'rollback',
      label: m(msg('Switch back to {version}'), { version: from }),
      ms: 11 * s,
      detail: m(msg('The previous container is back and passed its health check')),
      logEnd: [say(msg('{version} passed its health check; switched back'), { version: from })],
    })
    outcome = 'rolled_back'
  }
  if ((kind === 'apply' || kind === 'ports') && key !== 'stop' && key !== 'check') {
    script.splice(script.length - 1, 1, {
      key: 'rollback',
      label: m(msg('Switch back to the previous settings')),
      ms: 11 * s,
      detail: m(msg('The previous settings are back')),
      logEnd: [say(msg('The previous settings passed the health check; switched back'))],
    })
    outcome = 'rolled_back'
  }
  return {
    script,
    outcome,
    failure: failure(reason, {
      previous: outcome === 'rolled_back' && kind === 'upgrade' ? from : null,
      exitCode: reason === 'exited' ? 3 : null,
      freeBytes: reason === 'disk_full' ? 120_000_000 : null,
      detail:
        reason === 'docker_error'
          ? m(msg('Docker reported an error: {error}'), { error })
          : reason === 'folder_unwritable'
            ? m(msg('Something went wrong on the NAS: {error}'), { error })
            : null,
    }),
  }
}

export interface NewJob {
  kind: JobKind
  origin?: 'page' | 'service'
  from?: string | null
  to?: string | null
  plan?: JobPlan | null
  config?: Config | null
  /** What an install pulls (the manager's choice when it was asked for). */
  image?: ImageInfo | null
  /** A change of ports: before and after. */
  ports?: { from: Ports; to: Ports } | null
  startedAt?: number
  frozenAt?: number | null
}

/** Starts a job (adds it to the state). */
export function startJob(db: MockDb, spec: NewJob): MockJob {
  const origin = spec.origin ?? 'page'
  const image = spec.kind === 'install' ? (spec.image ?? installImage(db)) : null
  let built: Built
  switch (spec.kind) {
    case 'upgrade':
      built = upgradeScript(db, spec.from ?? '', spec.to ?? '', origin)
      break
    case 'package_upgrade':
      built = packageScript(db, spec.to ?? '')
      break
    case 'install':
      built = installScript(
        db,
        spec.config ?? db.config ?? defaultConfig,
        image ?? installImage(db),
      )
      break
    case 'apply':
      built = replaceScript(db, 'apply', spec.config ?? null, null)
      break
    case 'ports':
      built = replaceScript(db, 'ports', db.config, spec.ports?.to ?? null)
      break
    default:
      built = simpleScript(spec.kind)
  }
  built = withOtherFailure(db, spec.kind, built, origin, spec.from ?? null)
  const job: MockJob = {
    id: `j${String(db.nextId++).padStart(4, '0')}`,
    kind: spec.kind,
    origin,
    from: spec.from ?? null,
    to: spec.to ?? image?.version ?? null,
    plan: spec.plan ?? null,
    startedAt: spec.startedAt ?? Date.now(),
    frozenAt: spec.frozenAt ?? null,
    script: built.script,
    outcome: built.outcome,
    failure: built.failure,
    result: null,
    config: spec.config ? copy(spec.config) : null,
    image: image?.reference ?? null,
    ports: spec.ports ? copy(spec.ports) : null,
    applied: false,
    switched: false,
  }
  // The first log line says what the job is.
  const first = job.script[0]
  if (first && spec.kind === 'upgrade') {
    const opening =
      origin === 'service'
        ? say(msg('Vault for iCloud asked to upgrade to {to}'), { to: spec.to ?? '' })
        : say(msg('Upgrading the service: {from} → {to}'), {
            from: spec.from ?? '',
            to: spec.to ?? '',
          })
    first.logStart = [opening, ...(first.logStart ?? [])]
  }
  if (first && spec.kind === 'package_upgrade') {
    const opening = [
      say(msg('Upgrading this package: {from} → {to}'), {
        from: spec.from ?? '',
        to: spec.to ?? '',
      }),
    ]
    if (spec.plan?.next) {
      opening.push(
        say(msg('Next: upgrading the service to {version} once the package is installed'), {
          version: spec.plan.next.to,
        }),
      )
    }
    first.logStart = [...opening, ...(first.logStart ?? [])]
  }
  if (first && spec.kind === 'upgrade' && spec.plan?.step === 2) {
    first.logStart = [
      say(msg('Starting step 2: upgrading the service to {version}'), { version: spec.to ?? '' }),
      ...(first.logStart ?? []),
    ]
  }
  db.jobs.push(job)
  return job
}

/** Virtual milliseconds the job has run. */
export function elapsed(db: MockDb, job: MockJob, now: number): number {
  return job.frozenAt ?? Math.max(0, (now - job.startedAt) * db.speed)
}

export function totalMs(job: MockJob): number {
  return job.script.reduce((sum, step) => sum + step.ms, 0)
}

/** When (virtual ms) a step ends. */
function stepEnd(job: MockJob, key: string): number | null {
  let t = 0
  for (const step of job.script) {
    t += step.ms
    if (step.key === key) return t
  }
  return null
}

/** Started (a job the website asks for later is not there yet) and not over. */
export function isRunning(db: MockDb, job: MockJob, now: number): boolean {
  return (job.frozenAt !== null || now >= job.startedAt) && elapsed(db, job, now) < totalMs(job)
}

function entryAt(job: MockJob, at: number, spec: LogSpec): JobLogEntry {
  const time = iso(job.startedAt + at)
  return 'msg' in spec ? { time, msg: spec.msg } : { time, raw: spec.raw }
}

/** What `GET /jobs/{id}` answers at a moment. */
export function viewJob(db: MockDb, job: MockJob, now: number, offset = 0): Job {
  const t = elapsed(db, job, now)
  const steps: JobStep[] = []
  const log: JobLogEntry[] = []
  let cursor = 0
  let waiting = false
  for (const step of job.script) {
    const start = cursor
    const end = cursor + step.ms
    cursor = end
    if (t < start) {
      const shown = step.placeholder ?? step
      steps.push({
        key: shown.key,
        label: shown.label,
        status: 'pending',
        detail: null,
        progress: null,
      })
      continue
    }
    if (step.ms === 0 && !step.fails) {
      // A step that never runs (after a failure): it stays pending.
      steps.push({
        key: step.key,
        label: step.label,
        status: job.outcome === 'succeeded' ? 'done' : 'pending',
        detail: null,
        progress: null,
      })
      continue
    }
    for (const spec of step.logStart ?? []) log.push(entryAt(job, start, spec))
    if (t < end) {
      const into = t - start
      let progress: JobStep['progress'] = null
      if (step.progress?.kind === 'bytes') {
        const done = Math.round((step.progress.totalBytes * into) / step.ms)
        progress = {
          percent: Math.round((100 * into) / step.ms),
          detail: m(msg('{doneBytes} of {totalBytes}'), {
            doneBytes: done,
            totalBytes: step.progress.totalBytes,
          }),
        }
      } else if (step.progress?.kind === 'health') {
        const seconds = Math.floor(into / s)
        progress = {
          percent: Math.round((100 * seconds) / step.progress.limit),
          detail: m(msg('Waiting for the health check, {seconds} / {limit} seconds'), {
            seconds,
            limit: step.progress.limit,
          }),
        }
      } else if (step.progress?.kind === 'address') {
        const seconds = Math.floor(into / s)
        progress = {
          percent: Math.min(95, Math.round((100 * seconds) / 40)),
          detail: m(msg('Usually about 40 seconds; waited {seconds} so far'), { seconds }),
        }
      } else if (step.key === 'install') {
        progress = { percent: Math.round((100 * into) / step.ms), detail: null }
      }
      if (step.waits) waiting = true
      steps.push({
        key: step.key,
        label: step.label,
        status: 'running',
        detail:
          step.key === 'install' || step.key === 'create' || step.key === 'prepare'
            ? (step.detail ?? null)
            : null,
        progress,
      })
      continue
    }
    for (const spec of step.logEnd ?? []) log.push(entryAt(job, end, spec))
    steps.push({
      key: step.key,
      label: step.label,
      status: step.fails ? 'failed' : 'done',
      detail: step.fails ? (step.failedDetail ?? step.detail ?? null) : (step.detail ?? null),
      progress: null,
    })
  }
  const total = totalMs(job)
  const final = t >= total
  const status: Job['status'] = final ? job.outcome : waiting ? 'waiting' : 'running'
  return {
    id: job.id,
    kind: job.kind,
    status,
    origin: job.origin,
    from: job.from,
    to: job.to,
    plan: job.plan
      ? { ...job.plan, next: final && job.outcome === 'succeeded' ? null : job.plan.next }
      : null,
    ports: job.ports,
    steps,
    failure: final ? job.failure : null,
    result: final ? job.result : null,
    startedAt: iso(job.startedAt),
    finishedAt: final ? iso(job.startedAt + total) : null,
    log: log.slice(offset),
    nextOffset: log.length,
  }
}

/** The job's view without its log (in `GET /service` and `GET /jobs`). */
export function summary(db: MockDb, job: MockJob, now: number): Job {
  const { log: _log, nextOffset: _next, ...rest } = viewJob(db, job, now)
  return rest
}

/**
 * Applies what finished jobs did to the rest of the state: a new version, a
 * container created or removed, the next step of a plan. Called before
 * every answer.
 */
export function tick(db: MockDb, now: number): void {
  for (const job of [...db.jobs]) {
    const t = elapsed(db, job, now)
    const total = totalMs(job)
    const realEnd = job.startedAt + total / db.speed
    // Mid-job effects.
    if (job.kind === 'upgrade' && db.container && !job.applied) {
      const createEnd = stepEnd(job, 'create') ?? 0
      const prepareEnd = stepEnd(job, 'prepare')
      if (t >= (prepareEnd ?? stepEnd(job, 'download') ?? 0) && t < total) {
        db.container.status = t >= createEnd ? 'starting' : 'stopped'
      }
    }
    if (job.kind === 'package_upgrade' && !job.switched && job.outcome === 'succeeded') {
      const installEnd = stepEnd(job, 'install') ?? total
      if (t >= installEnd) {
        job.switched = true
        db.manager.version = job.to ?? db.manager.version
        db.manager.supportedImages = '>=1.0.0, <1.5.0'
        db.updates.package = { current: db.manager.version, available: null }
        // The new package starts the plan's next step as soon as QTS starts it.
        if (db.plan && job.frozenAt === null) {
          const plan = db.plan
          db.plan = null
          startJob(db, {
            kind: 'upgrade',
            from: db.container?.version ?? null,
            to: plan.service,
            plan: { id: plan.id, step: 2, of: 2, next: null },
            startedAt: job.startedAt + installEnd / db.speed,
          })
        }
      }
    }
    if (t < total || job.applied) continue
    job.applied = true
    finish(db, job, realEnd)
  }
}

function finish(db: MockDb, job: MockJob, at: number): void {
  const ok = job.outcome === 'succeeded'
  if (job.kind === 'package_upgrade' && !ok) db.plan = null
  switch (job.kind) {
    case 'upgrade': {
      if (!db.container) return
      const totalSeconds = Math.round(totalMs(job) / s)
      if (ok && job.to) {
        db.container.version = job.to
        db.container.image = releases.service.image
        db.container.hostname = hostnameFor(db.config?.network.domain ?? '')
        db.updates.service = { current: job.to, available: null }
        job.result = { version: job.to, restartedAt: iso(at), downtimeSeconds: totalSeconds - 38 }
      }
      db.container.status = 'running'
      db.container.startedAt = iso(at)
      db.logs = serviceLog(
        at,
        db.container.version,
        db.config?.network.httpPort ?? 8484,
        db.setupCode !== null,
      )
      return
    }
    case 'package_upgrade':
      if (ok) job.result = { version: job.to ?? db.manager.version }
      return
    case 'install': {
      if (!ok || !job.config) {
        // The manager removes what a failed install created and keeps its settings.
        db.previous = job.config
        db.previousKind = 'failed'
        return
      }
      db.installed = true
      db.config = copy(job.config)
      for (const path of [
        job.config.folders.data,
        job.config.folders.cache,
        ...job.config.folders.photos.map((p) => p.host),
      ]) {
        addFolder(db, path)
      }
      const existing = db.existingData[job.config.folders.data]
      const version = job.to ?? db.defaultImage.version
      db.setupCode = existing ? null : setupCode
      db.container = {
        name: 'icloud-vault',
        id: 'c3d91a7be402',
        daemon: 'system-docker',
        status: 'running',
        startedAt: iso(at),
        finishedAt: null,
        exitCode: null,
        restartCount: 0,
        version,
        image: job.image ?? `ghcr.io/ctsite/icloud-vault:${version}`,
        hostname: hostnameFor(job.config.network.domain),
      }
      db.logs = serviceLog(at, version, job.config.network.httpPort, db.setupCode !== null)
      db.existingData[job.config.folders.data] = version
      db.lease = dhcp(job.config) ? { ip: '192.168.1.57', since: at, moved: null } : null
      job.result = { version }
      return
    }
    case 'apply':
    case 'ports': {
      if (!db.container) return
      db.container.status = 'running'
      db.container.startedAt = iso(at)
      if (!ok || !db.config) return
      const asked =
        job.kind === 'ports' && job.ports ? portsApplied(db.config, job.ports.to) : job.config
      if (!asked) return
      // The new container takes the domain name in effect as its host name.
      const next: Config = {
        ...asked,
        network: { ...asked.network, domain: db.config.network.domain },
      }
      const changed = changesOf(db.config, next)
      db.config = copy(next)
      db.container.hostname = hostnameFor(next.network.domain)
      for (const path of [
        next.folders.data,
        next.folders.cache,
        ...next.folders.photos.map((p) => p.host),
      ]) {
        addFolder(db, path)
      }
      if (changed.includes('network')) {
        db.lease = dhcp(next) ? { ip: '192.168.1.57', since: at, moved: null } : null
      }
      db.logs = serviceLog(at, db.container.version, next.network.httpPort, db.setupCode !== null)
      job.result = { changed, restartedAt: iso(at), downtimeSeconds: 31 }
      return
    }
    case 'start':
    case 'restart':
      if (!ok && db.container) {
        db.container.status = 'exited'
        db.container.exitCode = job.failure?.exitCode ?? 1
        db.container.finishedAt = iso(at)
        return
      }
      if (db.container) {
        db.container.status = 'running'
        db.container.startedAt = iso(at)
        db.container.exitCode = null
        db.container.finishedAt = null
      }
      job.result = {}
      return
    case 'stop':
      if (ok && db.container) {
        db.container.status = 'stopped'
        db.container.finishedAt = iso(at)
        db.container.exitCode = 0
      }
      job.result = {}
      return
    case 'remove':
      if (!ok) return
      db.previous = db.config
      db.previousKind = 'removed'
      db.installed = false
      db.container = null
      db.config = null
      db.setupCode = null
      job.result = { keptFolders: true }
      return
  }
}

/** The config with the ports a change of ports made. */
function portsApplied(config: Config, to: Ports): Config {
  const next = copy(config)
  next.network.httpPort = to.httpPort
  next.network.httpsPort = to.httpsPort
  next.network.nasHttpPort = to.nasHttpPort
  next.network.nasHttpsPort = to.nasHttpsPort
  return next
}

/** What differs between two configs, as an apply's result names it. */
export function changesOf(a: Config, b: Config): Change[] {
  const out: Change[] = []
  const place = (c: Config) =>
    c.network.mode === 'own'
      ? `own ${c.network.iface} ${c.network.ip.trim()} ${c.network.mac}`
      : 'nas'
  if (place(a) !== place(b)) out.push('network')
  const ports = (c: Config) =>
    [
      c.network.httpPort,
      c.network.httpsPort,
      c.network.mode === 'nas' ? c.network.nasHttpPort : c.network.httpPort,
      c.network.mode === 'nas' ? c.network.nasHttpsPort : c.network.httpsPort,
    ].join(' ')
  if (ports(a) !== ports(b)) out.push('ports')
  const owned = (c: Config) => JSON.stringify([c.folders.data, c.folders.cache, c.folders.photos])
  if (owned(a) !== owned(b)) out.push('folders')
  if (a.folders.certificates !== b.folders.certificates) out.push('certificates')
  if (JSON.stringify(a.folders.extra) !== JSON.stringify(b.folders.extra)) out.push('extra')
  if (JSON.stringify(a.user) !== JSON.stringify(b.user)) out.push('user')
  return out
}

/** Creates a folder (and its parents) in the mock tree. */
export function addFolder(db: MockDb, path: string): void {
  if (db.folders[path]) return
  const parent = path.slice(0, path.lastIndexOf('/')) || '/'
  if (parent !== '/share' && parent !== '/') addFolder(db, parent)
  db.folders[path] = []
  const name = path.slice(parent.length + 1)
  const siblings = db.folders[parent] ?? []
  if (!siblings.includes(name)) siblings.push(name)
  db.folders[parent] = siblings
}

/** The job that runs or waits now, if any (the newest). */
export function activeJob(db: MockDb, now: number): MockJob | null {
  return [...db.jobs].reverse().find((job) => isRunning(db, job, now)) ?? null
}
