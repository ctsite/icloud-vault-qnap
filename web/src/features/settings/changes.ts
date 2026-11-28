import type { TFunction } from 'i18next'

import type { Config } from '@/api/types'

/** One change of the settings, in words, by what it touches. */
export interface Change {
  key: 'network' | 'mapping' | 'ports' | 'folders' | 'certificates' | 'extra' | 'user'
  text: string
}

/** What differs between the saved settings and the new ones, in words (the bar and the confirmation). */
export function describeChanges(t: TFunction, saved: Config, next: Config): Change[] {
  const out: Change[] = []
  const a = saved.network
  const b = next.network
  const moved =
    a.mode !== b.mode || (b.mode === 'own' && (a.iface !== b.iface || a.ip.trim() !== b.ip.trim()))
  if (moved) {
    let text: string
    if (b.mode === 'nas') text = t("the website's address becomes the NAS's address")
    else if (b.ip)
      text = t("the website's address becomes its own fixed address {address}", { address: b.ip })
    else text = t("the website's address becomes its own address from the router")
    out.push({ key: 'network', text })
  }
  if (a.mode === 'nas' && b.mode === 'nas') {
    if (a.nasHttpPort !== b.nasHttpPort) {
      out.push({
        key: 'mapping',
        text: t("the website's port on the NAS changes from {from} to {to}", {
          from: a.nasHttpPort ?? '',
          to: b.nasHttpPort ?? '',
        }),
      })
    }
    if (a.nasHttpsPort !== b.nasHttpsPort) {
      out.push({
        key: 'mapping',
        text: t("HTTPS's port on the NAS changes from {from} to {to}", {
          from: a.nasHttpsPort ?? '',
          to: b.nasHttpsPort ?? '',
        }),
      })
    }
  }
  const f = saved.folders
  const g = next.folders
  if (f.data !== g.data) {
    out.push({ key: 'folders', text: t('the data folder becomes {path}', { path: g.data }) })
  }
  if (f.cache !== g.cache) {
    out.push({ key: 'folders', text: t('the cache folder becomes {path}', { path: g.cache }) })
  }
  if (JSON.stringify(f.photos) !== JSON.stringify(g.photos)) {
    const added = g.photos.filter((p) => !f.photos.some((q) => q.host === p.host))
    out.push({
      key: 'folders',
      text:
        added.length === 1 && g.photos.length > f.photos.length
          ? t('the backup folder {path} is added', { path: added[0]?.host ?? '' })
          : t('the backup folders change'),
    })
  }
  if (f.certificates !== g.certificates) {
    out.push({
      key: 'certificates',
      text: g.certificates
        ? t('the HTTPS certificate folder becomes {path}', { path: g.certificates })
        : t('the HTTPS certificate folder is taken away'),
    })
  }
  if (JSON.stringify(f.extra) !== JSON.stringify(g.extra)) {
    const added = g.extra.filter((x) => !f.extra.some((y) => y.host === x.host))
    const removed = f.extra.filter((x) => !g.extra.some((y) => y.host === x.host))
    let text: string
    if (added.length === 1 && removed.length === 0) {
      text = t('the folder {path} is added', { path: added[0]?.host ?? '' })
    } else if (removed.length === 1 && added.length === 0) {
      text = t('the folder {path} is taken away', { path: removed[0]?.host ?? '' })
    } else {
      text = t('the other folders change')
    }
    out.push({ key: 'extra', text })
  }
  if (saved.user.name !== next.user.name) {
    out.push({ key: 'user', text: t('the run-as user becomes {name}', { name: next.user.name }) })
  }
  return out
}
