import type { useTranslation } from 'react-i18next'

import type { Config } from '@/api/types'
import { suggestPlace } from '@/lib/folders'

/** The folder the browser chooses for: 'data', 'cache', 'photo-1', 'certificates', 'extra-0'. */
export type BrowseTarget = string

/** The field path of a browse target, as the manager names it. */
export function fieldOf(target: BrowseTarget): string {
  if (target === 'data' || target === 'cache' || target === 'certificates')
    return `folders.${target}`
  const [kind, index] = target.split('-')
  return kind === 'photo' ? `folders.photos.${index}.host` : `folders.extra.${index}.host`
}

/** The folder a browse target names now. */
export function pathOf(config: Config, target: BrowseTarget): string {
  if (target === 'data') return config.folders.data
  if (target === 'cache') return config.folders.cache
  if (target === 'certificates') return config.folders.certificates
  const [kind, index] = target.split('-')
  const i = Number(index)
  return (kind === 'photo' ? config.folders.photos[i]?.host : config.folders.extra[i]?.host) ?? ''
}

/** The config with the folder a browse target names set to `path`. */
export function withPath(config: Config, target: BrowseTarget, path: string): Config {
  const folders = { ...config.folders }
  if (target === 'data') folders.data = path
  else if (target === 'cache') folders.cache = path
  else if (target === 'certificates') folders.certificates = path
  else {
    const [kind, index] = target.split('-')
    const i = Number(index)
    if (kind === 'photo') {
      folders.photos = folders.photos.map((folder, n) =>
        n === i ? { ...folder, host: path } : folder,
      )
    } else {
      folders.extra = folders.extra.map((folder, n) => {
        if (n !== i) return folder
        // A new folder's place follows its name until someone types one.
        const taken = folders.extra.filter((_, m) => m !== n).map((other) => other.container)
        const suggested = suggestPlace(folder.host, taken)
        const container =
          !folder.container || folder.container === suggested
            ? suggestPlace(path, taken)
            : folder.container
        return { ...folder, host: path, container }
      })
    }
  }
  return { ...config, folders }
}

export function browseTitle(
  t: ReturnType<typeof useTranslation>['t'],
  target: BrowseTarget,
): string {
  if (target === 'data') return t('Choose the data folder')
  if (target === 'cache') return t('Choose the cache folder')
  if (target === 'certificates') return t('Choose the HTTPS certificate folder')
  if (target.startsWith('photo-')) return t('Choose a backup folder')
  return t('Choose another folder')
}
