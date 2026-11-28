import { msg } from '@/api/messages'
import type { Config, Msg, PhotoFolder } from '@/api/types'

/**
 * The folder rules of docs/api.md ("Config"), checked while typing: each
 * folder, the folders together, and the places of the other folders inside
 * Vault for iCloud. The manager checks the same rules (and the disk) again;
 * the messages are its own, so both read the same.
 */
export const shareRoot = '/share'

/** Lexically normalised: one slash between names, no `.` or `..`, no trailing slash. */
export function normalizeFolder(input: string): string {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return trimmed
  const parts: string[] = []
  for (const part of trimmed.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** Whether `inner` is `outer` or below it. */
export function isWithin(inner: string, outer: string): boolean {
  return inner === outer || inner.startsWith(`${outer}/`)
}

function isSystemName(name: string): boolean {
  return name.startsWith('.') || name.startsWith('@')
}

/** What is wrong with one folder, or null. */
export function folderProblem(input: string): Msg | null {
  const path = normalizeFolder(input)
  if (!path) return { key: msg('Choose a folder') }
  if (!path.startsWith('/') || !isWithin(path, shareRoot) || path === shareRoot) {
    return { key: msg('Only folders under {path} can be used'), args: { path: shareRoot } }
  }
  if (new TextEncoder().encode(path).length > 4096) {
    return { key: msg('Only folders under {path} can be used'), args: { path: shareRoot } }
  }
  const names = path.slice(shareRoot.length + 1).split('/')
  if (names.some(isSystemName) || isWithin(path, '/share/Container/container-station-data')) {
    return { key: msg("System folders can't be used") }
  }
  return null
}

/** What a folder is to Vault for iCloud (the `{kind}` of the messages). */
export type FolderKind = 'data' | 'cache' | 'backup' | 'certificates' | 'other'

/** One NAS folder of a config: its field, what it is, its path and its place inside Vault for iCloud. */
export interface ChosenFolder {
  field: string
  kind: FolderKind
  path: string
  inside: string
}

const owned = (kind: FolderKind) => kind === 'data' || kind === 'cache' || kind === 'backup'

/** Every NAS folder of a config, with the field paths the manager names them by. */
export function chosenFolders(config: Config): ChosenFolder[] {
  const out: ChosenFolder[] = [
    { field: 'folders.data', kind: 'data', path: config.folders.data, inside: '/data' },
    { field: 'folders.cache', kind: 'cache', path: config.folders.cache, inside: '/cache' },
    ...config.folders.photos.map((folder, index): ChosenFolder => ({
      field: `folders.photos.${index}.host`,
      kind: 'backup',
      path: folder.host,
      inside: folder.container,
    })),
  ]
  if (config.folders.certificates.trim()) {
    out.push({
      field: 'folders.certificates',
      kind: 'certificates',
      path: config.folders.certificates,
      inside: '/certs',
    })
  }
  config.folders.extra.forEach((folder, index) =>
    out.push({
      field: `folders.extra.${index}.host`,
      kind: 'other',
      path: folder.host,
      inside: folder.container,
    }),
  )
  return out
}

const sameTwice: Msg = { key: msg('The same folder is chosen twice') }
const nested: Msg = { key: msg("A chosen folder can't be inside another chosen folder") }

/** The rule for two folders (`other` comes first in the config): the field that is wrong, and why. */
function together(mine: ChosenFolder, other: ChosenFolder): [string, Msg][] {
  const a = normalizeFolder(mine.path)
  const b = normalizeFolder(other.path)
  const same = a === b
  const mineIn = !same && isWithin(a, b)
  const otherIn = !same && isWithin(b, a)
  if (!same && !mineIn && !otherIn) return []
  if (!owned(other.kind)) return [[mine.field, same ? sameTwice : nested]]
  if (owned(mine.kind)) {
    const out: [string, Msg][] = [[mine.field, same ? sameTwice : nested]]
    if (otherIn) out.push([other.field, nested])
    return out
  }
  if (mine.kind === 'certificates') {
    if (same) {
      return [
        [
          mine.field,
          {
            key: msg(
              "This is a {kind} folder; it can't also be the certificate folder. Put the certificate in another folder.",
            ),
            args: { kind: other.kind },
          },
        ],
      ]
    }
    if (mineIn) return []
  } else if (same) {
    return [[mine.field, sameTwice]]
  } else if (mineIn) {
    return [
      [
        mine.field,
        {
          key: msg(
            'This folder is inside the {kind} folder, so Vault for iCloud already sees it, at {path}. There is no need to add it.',
          ),
          args: { kind: other.kind, path: `${other.inside}${a.slice(b.length)}` },
        },
      ],
    ]
  }
  return [
    [
      mine.field,
      {
        key: msg(
          "The {kind} folder {path} is inside this folder. Chosen folders can't contain each other; choose another one.",
        ),
        args: { kind: other.kind, path: b },
      },
    ],
  ]
}

/** Every folder problem of a config, by field: each folder alone, then the folders together. */
export function configFolderProblems(config: Config): Record<string, Msg> {
  const problems: Record<string, Msg> = {}
  const all = chosenFolders(config)
  for (const folder of all) {
    const problem = folderProblem(folder.path)
    if (problem) problems[folder.field] = problem
  }
  const valid = all.filter((folder) => !problems[folder.field])
  valid.forEach((mine, index) => {
    for (const other of valid.slice(0, index)) {
      for (const [field, problem] of together(mine, other)) problems[field] ??= problem
    }
  })
  Object.assign(problems, placeProblems(config))
  return problems
}

/** What Vault for iCloud keeps at its own places (the `{what}` of the messages). */
const servicePlaces: [string, string][] = [
  ['/data', 'data'],
  ['/cache', 'cache'],
  ['/tmp', 'temporary'],
]
const systemPlaces = [
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/proc',
  '/sys',
  '/dev',
  '/run',
  '/var',
  '/app',
  '/root',
  '/boot',
  '/opt',
]

/** A free place inside Vault for iCloud for a folder named like `host`: /mnt/<name>, numbered when taken. */
export function suggestPlace(host: string, taken: readonly string[]): string {
  const last = normalizeFolder(host).split('/').filter(Boolean).at(-1) ?? 'folder'
  const cleaned = last.replace(/[^A-Za-z0-9._-]/g, '-')
  const name = cleaned.replace(/^[-.]+|[-.]+$/g, '') ? cleaned : 'folder'
  const base = `/mnt/${name}`
  const clash = (place: string) => taken.some((t) => isWithin(place, t) || isWithin(t, place))
  if (!clash(base)) return base
  for (let n = 2; n < 100; n += 1) {
    if (!clash(`${base}-${n}`)) return `${base}-${n}`
  }
  return base
}

/** What is wrong with `place` as an other folder's place inside Vault for iCloud. */
export function placeProblem(place: string, host: string, taken: readonly string[]): Msg | null {
  const example = suggestPlace(host, taken)
  const raw = place.trim()
  if (!raw.startsWith('/') || raw.length > 4096) {
    return { key: msg('The place starts with /, for example /mnt/import.') }
  }
  const p = normalizeFolder(raw)
  if (p === '/') {
    return {
      key: msg(
        'Places under {root} are needed to run Vault for iCloud. Choose another one, for example {example}.',
      ),
      args: { root: '/', example },
    }
  }
  if (isWithin(p, '/certs')) {
    return {
      key: msg(
        '/certs is kept for the HTTPS certificate folder. Choose another one, for example {example}.',
      ),
      args: { example },
    }
  }
  const where = (path: string, what: string): Msg => ({
    key: msg(
      '{path} is where Vault for iCloud keeps its {what}. Choose another one, for example {example}.',
    ),
    args: { path, what, example },
  })
  for (const [at, what] of servicePlaces) {
    if (isWithin(p, at) || isWithin(at, p)) return where(at, what)
  }
  const first = p.split('/')[1] ?? ''
  if (/^icloud\d*$/.test(first)) return where(`/${first}`, 'backups')
  const root = systemPlaces.find((r) => isWithin(p, r))
  if (root) {
    return {
      key: msg(
        'Places under {root} are needed to run Vault for iCloud. Choose another one, for example {example}.',
      ),
      args: { root, example },
    }
  }
  const used = taken.find((t) => isWithin(p, t) || isWithin(t, p))
  if (used) {
    return {
      key: msg(
        'Another folder above already uses {path}. Choose another one, for example {example}.',
      ),
      args: { path: used, example },
    }
  }
  return null
}

/** The place problems of the other folders, by field. */
export function placeProblems(config: Config): Record<string, Msg> {
  const out: Record<string, Msg> = {}
  const taken: string[] = []
  config.folders.extra.forEach((folder, index) => {
    const problem = placeProblem(folder.container, folder.host, taken)
    if (problem) out[`folders.extra.${index}.container`] = problem
    else taken.push(normalizeFolder(folder.container))
  })
  return out
}

/** Where a newly added photo folder appears in the container: the lowest free /icloud<n>. */
export function nextPhotoMount(existing: readonly PhotoFolder[]): string {
  const used = new Set(existing.map((folder) => folder.container))
  if (!used.has('/icloud')) return '/icloud'
  for (let n = 2; n < 100; n += 1) {
    if (!used.has(`/icloud${n}`)) return `/icloud${n}`
  }
  return `/icloud${existing.length + 1}`
}

export const maxPhotoFolders = 8
export const maxExtraFolders = 8

/** The names of a folder path below /share, for a breadcrumb: share › Photos › iCloud. */
export function crumbs(path: string): { name: string; path: string }[] {
  const normal = normalizeFolder(path)
  if (!isWithin(normal, shareRoot)) return [{ name: 'share', path: shareRoot }]
  const out = [{ name: 'share', path: shareRoot }]
  let current = shareRoot
  for (const name of normal.slice(shareRoot.length).split('/').filter(Boolean)) {
    current = `${current}/${name}`
    out.push({ name, path: current })
  }
  return out
}
