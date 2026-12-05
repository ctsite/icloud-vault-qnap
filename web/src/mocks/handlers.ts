/**
 * The mock manager API, following docs/api.md: the same paths, envelope,
 * error codes, request checks (X-Icv-Request, Origin, method override) and
 * jobs. Development builds and the end-to-end build answer the page's
 * requests with it in the browser; unit tests use it in Node.
 */
import { delay, http, HttpResponse, type HttpResponseResolver } from 'msw'

import { dataRefusal, installImage } from './choice'
import { copy, defaultConfig, iso, type MockDb } from './db'
import { activeJob, addFolder, startJob, summary, tick, totalMs, viewJob, elapsed } from './sim'

import { msg } from '@/api/messages'
import type {
  Address,
  Config,
  DomainCheck,
  DomainTarget,
  FolderNotes,
  IpCheck,
  Msg,
  Network,
  PortCheck,
  Service,
  Session,
} from '@/api/types'
import { fillPlaceholders } from '@/i18n/spacing'
import {
  chosenFolders,
  configFolderProblems,
  folderProblem,
  isWithin,
  normalizeFolder,
} from '@/lib/folders'
import {
  addressFormProblem,
  domainProblem,
  maxPort,
  minNasPort,
  normalizeDomain,
  nasPortProblem,
  sameNasPorts,
  sameServicePorts,
  servicePortProblem,
} from '@/lib/network'
import { isNewer, satisfies } from '@/lib/version'

export interface MockStore {
  get: () => MockDb
  save: () => void
  /** Simulated latency in milliseconds. */
  latency?: number
}

const base = '*/api/v1'

function ok(data: unknown, status = 200) {
  return HttpResponse.json({ ok: true, data }, { status, headers: { 'Cache-Control': 'no-store' } })
}

function fail(
  status: number,
  code: string,
  message: Msg,
  extra: { fields?: Record<string, Msg>; details?: Record<string, unknown> } = {},
) {
  return HttpResponse.json(
    {
      ok: false,
      error: {
        code,
        message: fillPlaceholders(message.key, message.args ?? {}, 'en'),
        msg: message,
        ...extra,
      },
    },
    { status, headers: { 'Cache-Control': 'no-store' } },
  )
}

const busyMsg = { key: msg('Another task is still running. Wait for it to finish.') }

type Resolver = (args: {
  request: Request
  params: Record<string, string>
  db: MockDb
  now: number
}) => Response | Promise<Response>

/** Whether QTS's web server is being reconfigured (the end of a package install): it answers 502. */
function apacheBusy(db: MockDb, now: number): boolean {
  return db.jobs.some((job) => {
    if (job.kind !== 'package_upgrade' || job.frozenAt !== null || job.outcome !== 'succeeded')
      return false
    const t = elapsed(db, job, now)
    let end = 0
    for (const step of job.script) {
      end += step.ms
      if (step.key === 'install') return t > end - step.ms * 0.3 && t < end
    }
    return false
  })
}

async function readJson<T>(request: Request): Promise<Partial<T> | null> {
  try {
    return (await request.json()) as Partial<T>
  } catch {
    return null
  }
}

/** The ports the container publishes on the NAS now (free for itself). */
function ownPorts(db: MockDb): number[] {
  const n = db.installed ? db.config?.network : null
  if (n?.mode !== 'nas') return []
  return [n.nasHttpPort, n.nasHttpsPort].filter((p): p is number => p !== null)
}

function validateNetwork(db: MockDb, n: Network | undefined, fields: Record<string, Msg>) {
  if (!n) {
    fields.network = { key: msg('The request was not understood') }
    return
  }
  const portOf = (value: number | null) => String(value ?? '')
  for (const [field, value] of [
    ['network.httpPort', n.httpPort],
    ['network.httpsPort', n.httpsPort],
  ] as const) {
    const problem = servicePortProblem(portOf(value))
    if (problem) fields[field] = problem
  }
  if (n.httpPort === n.httpsPort) fields['network.httpsPort'] ??= sameServicePorts
  if (n.mode === 'nas') {
    for (const [field, value] of [
      ['network.nasHttpPort', n.nasHttpPort],
      ['network.nasHttpsPort', n.nasHttpsPort],
    ] as const) {
      const check = portCheck(db, value ?? 0)
      if (!check.available) fields[field] = check.msg
    }
    if (n.nasHttpPort === n.nasHttpsPort) fields['network.nasHttpsPort'] ??= sameNasPorts
    return
  }
  const iface = db.networks.find((candidate) => candidate.iface === n.iface)
  if (!iface) {
    fields['network.iface'] = n.iface
      ? {
          key: msg(
            "The NAS no longer has the network {network}. Choose a network again in Settings, or use the NAS's address.",
          ),
          args: { network: n.iface },
        }
      : { key: msg('Choose a network') }
    return
  }
  if (n.ip.trim()) {
    const held = db.installed && db.config?.network.mode === 'own' && db.config.network.ip === n.ip
    const check = ipCheck(db, n.iface, n.ip, held)
    if (!check.valid || !check.available) fields['network.ip'] = check.msg
  }
}

/** The website's addresses a name is compared with (docs/api.md, `POST /check/domain`). */
function expectedAddresses(db: MockDb, target: Partial<DomainTarget>, host: string): string[] {
  const n = db.installed ? db.config?.network : null
  const mode = target.mode ?? n?.mode ?? 'nas'
  const ip = (target.mode ? target.ip : n?.ip)?.trim() ?? ''
  if (mode === 'nas') {
    const nas = db.networks.flatMap((candidate) =>
      candidate.nasAddress ? [candidate.nasAddress] : [],
    )
    return nas.includes(host) ? [host, ...nas.filter((address) => address !== host)] : nas
  }
  if (ip) return [ip]
  const running = db.container?.status !== 'stopped' && db.container?.status !== 'exited'
  return n?.mode === 'own' && !n.ip && running && db.lease ? [db.lease.ip] : []
}

function domainCheck(db: MockDb, domain: string, expected: string[]): DomainCheck {
  const name = normalizeDomain(domain)
  const problem =
    domainProblem(name) ??
    (name
      ? null
      : {
          key: msg('Enter the whole name, with at least one dot, for example photos.example.com.'),
        })
  if (problem) return { valid: false, state: null, resolves: [], expected: [], msg: problem }
  const answer = db.dns[name]
  if (answer === 'slow')
    return { valid: true, state: 'unchecked', resolves: [], expected, msg: null }
  const resolves = [...(answer ?? [])].sort()
  let state: DomainCheck['state'] = 'elsewhere'
  if (resolves.length === 0) state = 'missing'
  else if (expected.length === 0) state = 'found'
  else if (resolves.some((address) => expected.includes(address))) state = 'here'
  return { valid: true, state, resolves, expected, msg: null }
}

function validateConfig(db: MockDb, config: Partial<Config> | undefined): Record<string, Msg> {
  const fields: Record<string, Msg> = {}
  if (!config?.folders || !config.user || !config.network) {
    return { folders: { key: msg('The request was not understood') } }
  }
  Object.assign(fields, configFolderProblems(config as Config))
  for (const folder of chosenFolders(config as Config)) {
    if (fields[folder.field] || (folder.kind !== 'certificates' && folder.kind !== 'other'))
      continue
    if (!db.folders[normalizeFolder(folder.path)]) {
      fields[folder.field] = {
        key: msg('This folder does not exist. Create it in File Station, or choose another one.'),
      }
    }
  }
  validateNetwork(db, config.network, fields)
  const domain = domainProblem(config.network.domain)
  if (domain) fields['network.domain'] = domain
  if (!db.users.some((user) => user.name === config.user?.name)) {
    fields.user = { key: msg('This NAS user no longer exists') }
  }
  return fields
}

function portCheck(db: MockDb, port: number): PortCheck {
  const problem = nasPortProblem(String(port))
  if (problem) return { valid: false, available: false, usedBy: null, msg: problem }
  const free = { key: msg('This port is free') }
  if (ownPorts(db).includes(port)) return { valid: true, available: true, usedBy: null, msg: free }
  const used = db.ports[port]
  if (!used) return { valid: true, available: true, usedBy: null, msg: free }
  const message: Msg =
    used.kind === 'qts'
      ? { key: msg("QTS's own pages use this port. Choose another one.") }
      : used.kind === 'container'
        ? {
            key: msg('The container {name} uses this port. Choose another one.'),
            args: { name: used.name ?? '' },
          }
        : { key: msg('Another program on the NAS uses this port. Choose another one.') }
  return { valid: true, available: false, usedBy: used, msg: message }
}

function ipToNumber(ip: string): number {
  return ip.split('.').reduce((n, part) => n * 256 + Number(part), 0)
}

function ipCheck(db: MockDb, iface: string, ip: string, held = false): IpCheck {
  const answer = (
    valid: boolean,
    available: boolean,
    reason: IpCheck['reason'],
    message: Msg,
    extra: Partial<IpCheck> = {},
  ): IpCheck => ({ valid, available, reason, msg: message, mac: null, name: null, ...extra })
  const on = db.networks.find((candidate) => candidate.iface === iface)
  if (!on) return answer(false, false, null, { key: msg('Choose a network') })
  const form = addressFormProblem(ip)
  if (form) return answer(false, false, null, form)
  const address = ip.trim()
  const [base = '0.0.0.0', bits = '0'] = (on.subnet ?? '0.0.0.0/0').split('/')
  const mask = Number(bits) === 0 ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0
  const network = (ipToNumber(base) & mask) >>> 0
  const broadcast = (network | (~mask >>> 0)) >>> 0
  const n = ipToNumber(address)
  const range = { first: on.first ?? '', last: on.last ?? '' }
  if ((n & mask) >>> 0 !== network) {
    return answer(false, false, null, {
      key: msg("This address is not on {network}'s network. Use one from {first} to {last}."),
      args: { network: on.name, ...range },
    })
  }
  if (n === network || n === broadcast) {
    return answer(false, false, null, {
      key: msg('The network keeps this address for itself. Use one from {first} to {last}.'),
      args: range,
    })
  }
  if (address === on.nasAddress) {
    return answer(false, false, null, {
      key: msg(
        "This is the NAS's own address. To share it, choose “Use the NAS's address” instead.",
      ),
    })
  }
  if (address === on.gateway) {
    return answer(false, false, null, {
      key: msg("This is the router's address. Choose another one."),
    })
  }
  const user = db.addresses[address]
  if (user && 'container' in user) {
    return answer(
      true,
      false,
      'container',
      {
        key: msg('The container {name} already uses this address. Choose another one.'),
        args: { name: user.container },
      },
      { name: user.container },
    )
  }
  if (db.probeBroken) {
    return answer(true, true, 'unchecked', {
      key: msg(
        "Can't check right now whether another device uses this address. You can go on; the install checks again.",
      ),
    })
  }
  if (user && 'mac' in user && !held) {
    return answer(
      true,
      false,
      'lan',
      {
        key: msg(
          'A device is using this address right now (MAC address {mac}). Choose another one.',
        ),
        args: { mac: user.mac },
      },
      { mac: user.mac },
    )
  }
  return answer(true, true, null, { key: msg('No device is using this address right now') })
}

function folderNotes(db: MockDb, config: Config): FolderNotes {
  const fields: FolderNotes['fields'] = {}
  for (const [field, problem] of Object.entries(configFolderProblems(config))) {
    fields[field] = { level: 'error', msg: problem }
  }
  const data = normalizeFolder(config.folders.data)
  const existing = db.existingData[data]
  if (!fields['folders.data'] && existing) {
    fields['folders.data'] = {
      level: 'info',
      msg: {
        key: msg(
          'This folder already holds Vault for iCloud data (version {version}); the new container continues with it',
        ),
        args: { version: existing },
      },
    }
  } else if (!fields['folders.data'] && (db.folders[data]?.length ?? 0) > 0) {
    fields['folders.data'] = {
      level: 'warning',
      msg: {
        key: msg(
          'This folder is not empty; Vault for iCloud adds its own files next to what is there',
        ),
      },
    }
  }
  config.folders.photos.forEach((folder, index) => {
    const field = `folders.photos.${index}.host`
    if (!fields[field] && isWithin(normalizeFolder(folder.host), '/share/Archive')) {
      fields[field] = {
        level: 'warning',
        msg: {
          key: msg(
            "The run-as user can't write to this folder yet; the install gives it to that user",
          ),
        },
      }
    }
  })
  const user = config.user.name
  const certs = normalizeFolder(config.folders.certificates)
  if (config.folders.certificates.trim() && !fields['folders.certificates']) {
    const owner = chosenFolders(config).find(
      (folder) =>
        (folder.kind === 'data' || folder.kind === 'cache' || folder.kind === 'backup') &&
        isWithin(certs, normalizeFolder(folder.path)) &&
        certs !== normalizeFolder(folder.path),
    )
    if (owner) {
      const inside = `${owner.inside}${certs.slice(normalizeFolder(owner.path).length)}`
      fields['folders.certificates'] = {
        level: 'warning',
        msg:
          owner.kind === 'data'
            ? {
                key: msg(
                  'This folder is inside the data folder, so Vault for iCloud already reads it, as {path}. Leave this field empty.',
                ),
                args: { path: inside },
              }
            : {
                key: msg(
                  'This folder is inside the {kind} folder, so Vault for iCloud already sees it, at {path}. There is no need to add it.',
                ),
                args: { kind: owner.kind, path: inside },
              },
      }
    } else if (!db.folders[certs]) {
      fields['folders.certificates'] = {
        level: 'error',
        msg: {
          key: msg('This folder does not exist. Create it in File Station, or choose another one.'),
        },
      }
    } else if (certs.startsWith('/share/Web/certs/photos.example.com')) {
      fields['folders.certificates'] = {
        level: 'info',
        msg: {
          key: msg(
            'Found {count} certificate or key files, such as {fileName}; the run-as user {user} can read them.',
          ),
          args: { count: 3, fileName: 'fullchain.pem', user },
        },
      }
    } else {
      fields['folders.certificates'] = {
        level: 'warning',
        msg: {
          key: msg(
            'This folder has no .pem, .crt, .cer or .key files. You can enter it and put the certificate in later, or enter the folder that holds it.',
          ),
        },
      }
    }
  }
  config.folders.extra.forEach((folder, index) => {
    const field = `folders.extra.${index}.host`
    if (fields[field]) return
    const path = normalizeFolder(folder.host)
    if (!db.folders[path]) {
      fields[field] = {
        level: 'error',
        msg: {
          key: msg('This folder does not exist. Create it in File Station, or choose another one.'),
        },
      }
    } else if (isWithin(path, '/share/Archive')) {
      fields[field] = {
        level: 'warning',
        msg: {
          key: msg(
            "The run-as user {user} can't read this folder yet. Give it read access in File Station.",
          ),
          args: { user },
        },
      }
    } else {
      fields[field] = {
        level: 'info',
        msg: { key: msg('The folder exists; the run-as user {user} can read it.'), args: { user } },
      }
    }
  })
  return { fields }
}

/** Where the website is, as the manager says it (`GET /service`). */
function addressBody(db: MockDb): Address | null {
  const config = db.config
  if (!config) return null
  const n = config.network
  if (n.mode === 'nas') return { ip: null, since: null, moved: null, network: null }
  const network = db.networks.find((candidate) => candidate.iface === n.iface) ?? null
  const running = db.container?.status !== 'stopped' && db.container?.status !== 'exited'
  if (n.ip) return { ip: n.ip, since: null, moved: null, network }
  const lease = db.lease
  return {
    ip: running && lease ? lease.ip : null,
    since: lease ? iso(lease.since) : null,
    moved: lease?.moved ? { from: lease.moved.from, at: iso(lease.moved.at) } : null,
    network,
  }
}

/** A config as the manager keeps it: the network's fields of its mode, a MAC address. */
function normalized(config: Config): Config {
  const next = copy(config)
  if (next.network.mode === 'own') {
    next.network.nasHttpPort = null
    next.network.nasHttpsPort = null
  }
  next.network.mac ||= defaultConfig.network.mac
  next.network.domain = normalizeDomain(next.network.domain)
  return next
}

function serviceBody(db: MockDb, now: number): Service {
  const active = activeJob(db, now)
  const job = active ? summary(db, active, now) : null
  if (db.installed) {
    return {
      installed: true,
      container: db.container,
      config: db.config,
      address: addressBody(db),
      https: null,
      setupCode: db.setupCode,
      job,
    }
  }
  return {
    installed: false,
    container: null,
    config: null,
    address: null,
    https: null,
    setupCode: null,
    job,
    defaults: { ...copy(defaultConfig), network: { ...copy(defaultConfig.network), mac: db.mac } },
    previous: db.previous,
    previousKind: db.previous ? db.previousKind : null,
    image: installImage(db),
  }
}

function sessionBody(db: MockDb): Session {
  return {
    user: 'admin',
    manager: {
      version: db.manager.version,
      arch: 'x86_64',
      protocol: 1,
      supportedImages: db.manager.supportedImages,
      defaultImage: db.defaultImage.version,
    },
    nas: { hostname: 'NAS', timezone: 'Asia/Taipei' },
    docker:
      db.access === 'docker_down'
        ? { ok: false, version: null, error: { key: msg('Container Station is not running') } }
        : { ok: true, version: '27.1.2-qnap8', error: null },
  }
}

function logText(db: MockDb): string {
  return db.logs.map((line) => `${line.time} ${line.text}`).join('\n') + '\n'
}

export function createHandlers(store: MockStore) {
  const route =
    (resolver: Resolver, { docker = true } = {}): HttpResponseResolver =>
    async ({ request, params }) => {
      if (store.latency) await delay(store.latency)
      const db = store.get()
      const now = Date.now()
      if (db.access === 'offline') return HttpResponse.error()
      if (apacheBusy(db, now)) {
        return new HttpResponse('<html><body>Bad Gateway</body></html>', {
          status: 502,
          headers: { 'Content-Type': 'text/html' },
        })
      }
      if (db.expiresAt !== null && now > db.expiresAt) db.access = 'expired'
      if (db.access === 'expired')
        return fail(401, 'auth_required', { key: msg('Your QTS session has ended') })
      if (db.access === 'not_admin') {
        return fail(403, 'admin_required', {
          key: msg('Only QTS administrators can manage Vault for iCloud'),
        })
      }
      if (db.access === 'qts_down') {
        return fail(503, 'qts_unavailable', { key: msg('QTS did not answer the sign-in check') })
      }
      if (request.method !== 'GET') {
        if (request.headers.get('X-Icv-Request') !== '1') {
          return fail(403, 'missing_header', {
            key: msg('This request did not come from the management page'),
          })
        }
        const origin = request.headers.get('Origin')
        if (origin && new URL(origin).host !== new URL(request.url).host) {
          return fail(403, 'bad_origin', {
            key: msg('This request did not come from the management page'),
          })
        }
      }
      if (docker && db.access === 'docker_down') {
        return fail(503, 'docker_unavailable', { key: msg('Container Station is not running') })
      }
      tick(db, now)
      const response = await resolver({
        request,
        params: params as Record<string, string>,
        db,
        now,
      })
      store.save()
      return response
    }

  const busy = (db: MockDb, now: number) => {
    const active = activeJob(db, now)
    return active ? fail(409, 'busy', busyMsg, { details: { jobId: active.id } }) : null
  }

  const methodOf = (request: Request) => request.headers.get('X-Icv-Method') ?? request.method

  return [
    http.get(
      `${base}/session`,
      route(({ db }) => ok(sessionBody(db)), { docker: false }),
    ),

    http.get(
      `${base}/service`,
      route(({ db, now }) => ok(serviceBody(db, now))),
    ),

    http.get(
      `${base}/service/stats`,
      route(({ db }) => {
        const status = db.container?.status
        if (status === 'running' || status === 'unhealthy' || status === 'starting') {
          return ok({
            cpuPercent: status === 'starting' ? 38.4 : 2.1,
            memoryBytes: status === 'starting' ? 92_000_000 : 186_000_000,
            memoryLimitBytes: 8_000_000_000,
          })
        }
        return ok({ cpuPercent: null, memoryBytes: null, memoryLimitBytes: null })
      }),
    ),

    http.get(
      `${base}/service/logs`,
      route(({ request, db }) => {
        const url = new URL(request.url)
        const tail = Math.min(2000, Math.max(1, Number(url.searchParams.get('tail') ?? 200) || 200))
        const errorsOnly = url.searchParams.get('level') === 'error'
        const lines = db.logs.filter(
          (line) => !errorsOnly || line.level === 'error' || line.level === 'warn',
        )
        return ok({ lines: lines.slice(-tail), truncated: lines.length > tail })
      }),
    ),

    http.get(
      `${base}/service/logs/download`,
      route(
        ({ db }) =>
          new HttpResponse(logText(db), {
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Content-Disposition': 'attachment; filename="icloud-vault-20261124-1025.log"',
            },
          }),
      ),
    ),

    http.post(
      `${base}/service`,
      route(async ({ request, db, now }) => {
        const method = methodOf(request)
        const blocked = busy(db, now)
        if (method === 'DELETE') {
          if (!db.installed) return fail(409, 'conflict', { key: msg('There is no container yet') })
          if (blocked) return blocked
          return ok({ jobId: startJob(db, { kind: 'remove' }).id }, 202)
        }
        if (method !== 'POST')
          return fail(405, 'method_not_allowed', { key: msg('The request was not understood') })
        if (db.installed) return fail(409, 'conflict', { key: msg('The container already exists') })
        if (blocked) return blocked
        const body = await readJson<{ config: Config; image?: string }>(request)
        const fields = validateConfig(db, body?.config)
        if (Object.keys(fields).length) {
          return fail(422, 'validation', { key: msg('Check the fields marked in red') }, { fields })
        }
        if (db.arriving) {
          db.serviceReleases = [db.arriving, ...db.serviceReleases]
          db.arriving = null
        }
        // The choice of this moment goes into the job; the page's is only compared with it.
        const image = installImage(db)
        if (body?.image !== undefined && body.image !== image.reference) {
          return fail(
            409,
            'image_changed',
            {
              key: msg('The version to install is now {version}. Check it, then install again.'),
              args: { version: image.version },
            },
            { details: { image } },
          )
        }
        const refusal = dataRefusal(db, normalizeFolder(body?.config?.folders.data ?? ''), image)
        if (refusal) {
          return fail(
            422,
            'validation',
            { key: msg('Check the fields marked in red') },
            { fields: { 'folders.data': refusal } },
          )
        }
        const job = startJob(db, {
          kind: 'install',
          to: image.version,
          image,
          config: body?.config ? normalized(body.config) : null,
        })
        return ok({ jobId: job.id }, 202)
      }),
    ),

    http.post(
      `${base}/service/config`,
      route(async ({ request, db, now }) => {
        if (methodOf(request) !== 'PUT') {
          return fail(405, 'method_not_allowed', { key: msg('The request was not understood') })
        }
        if (!db.installed || !db.config)
          return fail(409, 'conflict', { key: msg('There is no container yet') })
        const blocked = busy(db, now)
        if (blocked) return blocked
        const body = await readJson<{ config: Config }>(request)
        // The domain name is saved on its own: the one in effect goes on.
        if (body?.config?.network) body.config.network.domain = db.config.network.domain
        const fields = validateConfig(db, body?.config)
        if (Object.keys(fields).length) {
          return fail(422, 'validation', { key: msg('Check the fields marked in red') }, { fields })
        }
        if (JSON.stringify(body?.config) === JSON.stringify(db.config)) {
          return fail(409, 'no_changes', { key: msg('Nothing has changed') })
        }
        const config = body?.config ? normalized(body.config) : null
        return ok({ jobId: startJob(db, { kind: 'apply', config }).id }, 202)
      }),
    ),

    http.post(
      `${base}/service/domain`,
      route(async ({ request, db }) => {
        if (methodOf(request) !== 'PUT') {
          return fail(405, 'method_not_allowed', { key: msg('The request was not understood') })
        }
        const body = await readJson<{ domain: string }>(request)
        if (typeof body?.domain !== 'string')
          return fail(400, 'bad_request', { key: msg('The request was not understood') })
        if (!db.installed || !db.config)
          return fail(409, 'conflict', { key: msg('There is no container yet') })
        const domain = normalizeDomain(body.domain)
        const problem = domainProblem(domain)
        if (problem) {
          return fail(
            422,
            'validation',
            { key: msg('Check the fields marked in red') },
            { fields: { domain: problem } },
          )
        }
        db.config.network.domain = domain
        return ok({ domain })
      }),
    ),

    ...(['start', 'stop', 'restart'] as const).map((kind) =>
      http.post(
        `${base}/service/${kind}`,
        route(({ db, now }) => {
          if (!db.installed) return fail(409, 'conflict', { key: msg('There is no container yet') })
          return busy(db, now) ?? ok({ jobId: startJob(db, { kind }).id }, 202)
        }),
      ),
    ),

    http.get(
      `${base}/updates`,
      route(({ db }) => ok(db.updates), { docker: false }),
    ),

    http.post(
      `${base}/updates/check`,
      route(
        async ({ db, now }) => {
          if (db.failures.check) {
            db.updates.error = { key: msg('GitHub could not be reached') }
            return ok(db.updates)
          }
          if (db.github === 'slow') await delay(60_000)
          db.updates.checkedAt = iso(now)
          if (db.github === 'down') {
            db.updates.error = { key: msg('GitHub could not be reached') }
            return ok(db.updates)
          }
          if (db.github === 'limited') {
            db.updates.error = {
              key: msg("GitHub's rate limit was reached; checking again after {retryAt}"),
              args: { retryAt: iso(now + 40 * 60_000) },
            }
            return ok(db.updates)
          }
          db.updates.error = null
          return ok(db.updates)
        },
        { docker: false },
      ),
    ),

    http.post(
      `${base}/upgrades`,
      route(async ({ request, db, now }) => {
        const blocked = busy(db, now)
        if (blocked) return blocked
        const body = await readJson<{ target: string }>(request)
        const target = body?.target
        const pkg = db.updates.package.available
        const service = db.updates.service.available
        const needsPackage =
          !!service &&
          ((!!service.requiresPackage && isNewer(service.requiresPackage, db.manager.version)) ||
            !satisfies(service.version, db.manager.supportedImages))
        const startService = (plan: { id: string } | null) =>
          startJob(db, {
            kind: 'upgrade',
            from: db.container?.version ?? null,
            to: service?.version ?? null,
            plan: plan ? { id: plan.id, step: 2, of: 2, next: null } : null,
          })
        const startPackage = (plan: { id: string; service: string } | null) =>
          startJob(db, {
            kind: 'package_upgrade',
            from: db.manager.version,
            to: pkg?.version ?? null,
            plan: plan
              ? { id: plan.id, step: 1, of: 2, next: { kind: 'upgrade', to: plan.service } }
              : null,
          })
        if (target === 'service') {
          if (!service || !db.installed)
            return fail(409, 'no_update', { key: msg('There is nothing to upgrade') })
          if (needsPackage) {
            const version = service.requiresPackage ?? pkg?.version ?? ''
            return fail(
              409,
              'package_too_old',
              { key: msg('Upgrade the package to {version} first'), args: { version } },
              { details: { requiredPackage: version } },
            )
          }
          return ok({ jobId: startService(null).id, planId: null }, 202)
        }
        if (target === 'package') {
          if (!pkg) return fail(409, 'no_update', { key: msg('There is nothing to upgrade') })
          return ok({ jobId: startPackage(null).id, planId: null }, 202)
        }
        if (target === 'all') {
          if (pkg && service && db.installed) {
            const plan = { id: `p${String(db.nextId).padStart(4, '0')}`, service: service.version }
            db.plan = plan
            return ok({ jobId: startPackage(plan).id, planId: plan.id }, 202)
          }
          if (pkg) return ok({ jobId: startPackage(null).id, planId: null }, 202)
          if (service && db.installed && !needsPackage) {
            return ok({ jobId: startService(null).id, planId: null }, 202)
          }
          return fail(409, 'no_update', { key: msg('There is nothing to upgrade') })
        }
        return fail(400, 'bad_request', { key: msg('The request was not understood') })
      }),
    ),

    http.get(
      `${base}/jobs`,
      route(
        ({ request, db, now }) => {
          const active = new URL(request.url).searchParams.get('active') === '1'
          const jobs = db.jobs
            .filter((job) => !active || elapsed(db, job, now) < totalMs(job))
            .slice(-20)
            .map((job) => summary(db, job, now))
          return ok({ jobs })
        },
        { docker: false },
      ),
    ),

    http.get(
      `${base}/jobs/:id`,
      route(
        ({ request, params, db, now }) => {
          const job = db.jobs.find((candidate) => candidate.id === params.id)
          if (!job) return fail(404, 'not_found', { key: msg('Not found') })
          const offset = Math.max(
            0,
            Number(new URL(request.url).searchParams.get('offset') ?? 0) || 0,
          )
          return ok(viewJob(db, job, now, offset))
        },
        { docker: false },
      ),
    ),

    http.get(
      `${base}/fs`,
      route(
        ({ request, db }) => {
          const path = normalizeFolder(new URL(request.url).searchParams.get('path') ?? '/share')
          if (path !== '/share' && folderProblem(path)) {
            return fail(
              422,
              'validation',
              { key: msg('Check the fields marked in red') },
              { fields: { path: folderProblem(path) ?? { key: msg('Not found') } } },
            )
          }
          const names = db.folders[path]
          if (!names) return fail(404, 'not_found', { key: msg('Not found') })
          const dirs = [...names]
            .filter(
              (name) =>
                !name.startsWith('.') &&
                !name.startsWith('@') &&
                `${path}/${name}` !== '/share/Container/container-station-data',
            )
            .sort((a, b) => a.localeCompare(b))
            .map((name) => ({ name, path: `${path}/${name}`, selectable: true }))
          const share = path.split('/').slice(0, 3).join('/')
          return ok({
            path,
            parent: path === '/share' ? null : path.slice(0, path.lastIndexOf('/')),
            dirs,
            freeBytes: path === '/share' ? null : (db.freeBytes[share] ?? null),
          })
        },
        { docker: false },
      ),
    ),

    http.post(
      `${base}/fs/mkdir`,
      route(
        async ({ request, db }) => {
          const body = await readJson<{ path: string }>(request)
          const path = normalizeFolder(body?.path ?? '')
          const name = path.slice(path.lastIndexOf('/') + 1)
          const parent = path.slice(0, path.lastIndexOf('/'))
          if (!name || name.startsWith('.') || /[\\]/.test(name)) {
            return fail(
              422,
              'validation',
              { key: msg('Check the fields marked in red') },
              {
                fields: { path: { key: msg("A folder name can't contain / or start with a dot") } },
              },
            )
          }
          const problem = folderProblem(path)
          if (problem || !db.folders[parent]) {
            return fail(
              422,
              'validation',
              { key: msg('Check the fields marked in red') },
              {
                fields: {
                  path: problem ?? {
                    key: msg('This folder does not exist, and neither does the folder above it'),
                  },
                },
              },
            )
          }
          if (db.folders[path]) {
            return fail(
              422,
              'validation',
              { key: msg('Check the fields marked in red') },
              {
                fields: { path: { key: msg('A folder with this name already exists') } },
              },
            )
          }
          addFolder(db, path)
          return ok({ path })
        },
        { docker: false },
      ),
    ),

    http.post(
      `${base}/check/folders`,
      route(
        async ({ request, db }) => {
          const body = await readJson<{ config: Config }>(request)
          if (!body?.config?.folders)
            return fail(400, 'bad_request', { key: msg('The request was not understood') })
          return ok(folderNotes(db, body.config))
        },
        { docker: false },
      ),
    ),

    http.post(
      `${base}/check/port`,
      route(async ({ request, db }) => {
        const body = await readJson<{ port: number }>(request)
        const port = Number(body?.port)
        if (!Number.isInteger(port) || port < 1 || port > maxPort) {
          return ok({
            valid: false,
            available: false,
            usedBy: null,
            msg: {
              key: msg('Enter a port from {min} to {max}'),
              args: { min: minNasPort, max: maxPort },
            },
          })
        }
        return ok(portCheck(db, port))
      }),
    ),

    http.post(
      `${base}/check/ip`,
      route(async ({ request, db }) => {
        const body = await readJson<{ iface: string; ip: string }>(request)
        const held =
          db.installed && db.config?.network.mode === 'own' && db.config.network.ip === body?.ip
        return ok(ipCheck(db, body?.iface ?? '', body?.ip ?? '', held))
      }),
    ),

    http.post(
      `${base}/check/domain`,
      route(async ({ request, db }) => {
        const body = await readJson<{
          domain: string
          mode: DomainTarget['mode']
          ip: string
          host: string
        }>(request)
        const ip = body?.mode === 'own' ? (body.ip ?? '').trim() : ''
        const wrong = ip ? addressFormProblem(ip) : null
        if (wrong) {
          return fail(
            422,
            'validation',
            { key: msg('Check the fields marked in red') },
            { fields: { ip: wrong } },
          )
        }
        const expected = expectedAddresses(db, body ?? {}, body?.host ?? '')
        const check = domainCheck(db, body?.domain ?? '', expected)
        // The NAS waits for a resolver that does not answer.
        if (check.state === 'unchecked') await delay(store.latency ? 2000 : 300)
        return ok(check)
      }),
    ),

    http.get(
      `${base}/networks`,
      route(({ db }) => ok({ networks: db.networks }), { docker: false }),
    ),

    http.get(
      `${base}/network/mapping`,
      route(({ request, db }) => {
        const url = new URL(request.url)
        const http = Number(url.searchParams.get('httpPort'))
        const https = Number(url.searchParams.get('httpsPort'))
        const usable = (port: number) => portCheck(db, port).available
        if (http !== https && usable(http) && usable(https)) {
          return ok({ nasHttpPort: http, nasHttpsPort: https })
        }
        let first = 8484
        while (!usable(first)) first += 1
        let second = Math.max(8485, first + 1)
        while (!usable(second) || second === first) second += 1
        return ok({ nasHttpPort: first, nasHttpsPort: second })
      }),
    ),

    http.post(
      `${base}/service/address/seen`,
      route(({ db }) => {
        if (db.lease) db.lease.moved = null
        return ok({})
      }),
    ),

    http.get(
      `${base}/nas/users`,
      route(({ db }) => ok({ users: db.users }), { docker: false }),
    ),

    http.all(
      `${base}/*`,
      route(() => fail(404, 'not_found', { key: msg('Not found') }), { docker: false }),
    ),
  ]
}
