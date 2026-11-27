import { msg } from '@/api/messages'
import type { Config, Msg, PhotoFolder } from '@/api/types'

/**
 * The folder rules of docs/api.md ("Config"), checked while typing. The
 * manager checks the same rules (and the disk) again; the messages are its
 * own, so both read the same.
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

/** Field paths as the manager names them: folders.data, folders.photos.1.host. */
export function folderFields(config: Config): [string, string][] {
  return [
    ['folders.data', config.folders.data],
    ['folders.cache', config.folders.cache],
    ...config.folders.photos.map((folder, index): [string, string] => [
      `folders.photos.${index}.host`,
      folder.host,
    ]),
  ]
}

/** Every folder problem of a config, by field: each folder alone, then the folders together. */
export function configFolderProblems(config: Config): Record<string, Msg> {
  const problems: Record<string, Msg> = {}
  const fields = folderFields(config)
  for (const [field, path] of fields) {
    const problem = folderProblem(path)
    if (problem) problems[field] = problem
  }
  const valid = fields.filter(([field]) => !problems[field])
  valid.forEach(([field, path], index) => {
    const mine = normalizeFolder(path)
    for (const [otherField, otherPath] of valid.slice(0, index)) {
      const other = normalizeFolder(otherPath)
      if (mine === other) {
        problems[field] = { key: msg('The same folder is chosen twice') }
      } else if (isWithin(mine, other) || isWithin(other, mine)) {
        problems[field] ??= { key: msg("A chosen folder can't be inside another chosen folder") }
        if (isWithin(other, mine)) {
          problems[otherField] ??= {
            key: msg("A chosen folder can't be inside another chosen folder"),
          }
        }
      }
    }
  })
  return problems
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
