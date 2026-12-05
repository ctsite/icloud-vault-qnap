/**
 * What an install pulls, as the manager chooses it (docs/api.md, `GET /service`
 * `image`): of GitHub's last answer, the newest release by SemVer this package
 * can run, by digest; the version built into the package when GitHub has not
 * been asked, the last check failed, or nothing fits.
 */
import type { MockDb } from './db'

import { msg } from '@/api/messages'
import type { ImageInfo, Msg, ServiceRelease } from '@/api/types'
import { compareVersions, isNewer, parseVersion, satisfies } from '@/lib/version'

const repository = 'ghcr.io/ctsite/icloud-vault'
const digest = /^ghcr\.io\/ctsite\/icloud-vault@sha256:[0-9a-f]{64}$/

/** Whether this package runs the release: by digest, no preview, inside the range, no newer package needed. */
export function runs(db: MockDb, release: ServiceRelease): boolean {
  const version = parseVersion(release.version)
  if (!version || version.pre.length > 0 || !digest.test(release.image)) return false
  if (!satisfies(release.version, db.manager.supportedImages)) return false
  return !release.requiresPackage || !isNewer(release.requiresPackage, db.manager.version)
}

export function installImage(db: MockDb): ImageInfo {
  const builtIn = (reason: ImageInfo['reason']): ImageInfo => ({
    version: db.defaultImage.version,
    reference: `${repository}:${db.defaultImage.version}`,
    sizeBytes: db.defaultImage.sizeBytes,
    source: 'package',
    reason,
  })
  if (!db.updates.checkedAt) return builtIn('unchecked')
  if (db.updates.error) return builtIn(db.github === 'limited' ? 'rate_limited' : 'unreachable')
  const newest = db.serviceReleases
    .filter((release) => runs(db, release))
    .sort((a, b) => compareVersions(b.version, a.version))[0]
  if (!newest) return builtIn('none_fits')
  return {
    version: newest.version,
    reference: newest.image,
    sizeBytes: newest.sizeBytes,
    source: 'github',
    reason: null,
  }
}

/** Why an install of `image` can't use the data folder: data of a newer version is there. */
export function dataRefusal(db: MockDb, folder: string, image: ImageInfo): Msg | null {
  const data = db.existingData[folder]
  if (!data || !isNewer(data, image.version)) return null
  return image.source === 'github' || image.reason === 'none_fits'
    ? {
        key: msg(
          'This folder holds data of Vault for iCloud {version}, newer than {installs}, the newest version this package can install. Install a newer package first, or choose another folder.',
        ),
        args: { version: data, installs: image.version },
      }
    : {
        key: msg(
          "This folder holds data of Vault for iCloud {version}, newer than {installs}, the version built into this package, and GitHub can't be asked for a newer one right now. Try again later, or choose another folder.",
        ),
        args: { version: data, installs: image.version },
      }
}
