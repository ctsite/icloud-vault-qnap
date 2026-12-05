import { describe, expect, it } from 'vitest'

import { dataRefusal, installImage } from './choice'
import { createDb, defaultConfig, serviceRelease } from './db'
import { applyTweaks } from './tweaks'

import { ApiError } from '@/api/client'
import { endpoints } from '@/api/endpoints'
import { setupMockApi } from '@/test/server'

const api = setupMockApi()

/** The fresh mock once the wizard has asked GitHub. */
function checked(...tweakNames: string[]) {
  const db = createDb('fresh')
  applyTweaks(db, tweakNames)
  db.updates.checkedAt = '2026-12-05T08:00:00Z'
  if (db.github === 'down' || db.github === 'limited') {
    db.updates.error = { key: 'GitHub could not be reached' }
  }
  return db
}

/** What the mock's install pulls: the manager's choice (docs/api.md, `GET /service` `image`). */
describe('the mock install choice', () => {
  it('is the built-in version until GitHub has been asked', () => {
    expect(installImage(createDb('fresh'))).toEqual({
      version: '1.3.2',
      reference: 'ghcr.io/ctsite/icloud-vault:1.3.2',
      sizeBytes: 210_000_000,
      source: 'package',
      reason: 'unchecked',
    })
  })

  it('pulls the newest release this package can run, by digest', () => {
    // By default 1.4.0 needs a newer package, so 1.3.2 from GitHub, as before.
    expect(installImage(checked())).toMatchObject({
      version: '1.3.2',
      source: 'github',
      reason: null,
    })
    expect(installImage(checked()).reference).toMatch(/^ghcr\.io\/ctsite\/icloud-vault@sha256:/)
    expect(installImage(checked('install-newest-fits'))).toMatchObject({
      version: '1.3.4',
      sizeBytes: 212_000_000,
      source: 'github',
    })
    expect(installImage(checked('install-newest-out-of-range')).version).toBe('1.3.3')
    expect(installImage(checked('install-needs-package')).version).toBe('1.3.3')
  })

  it('orders by SemVer and passes over previews and images by tag', () => {
    const db = checked()
    db.serviceReleases = [
      serviceRelease('1.3.9'),
      serviceRelease('1.3.12-beta.1'),
      { ...serviceRelease('1.3.11'), image: 'ghcr.io/ctsite/icloud-vault:1.3.11' },
      serviceRelease('1.3.10'),
    ]
    expect(installImage(db).version).toBe('1.3.10')
  })

  it('falls back to the built-in version, saying why', () => {
    expect(installImage(checked('install-github-down')).reason).toBe('unreachable')
    expect(installImage(checked('install-rate-limited')).reason).toBe('rate_limited')
    expect(installImage(checked('install-none-fits'))).toMatchObject({
      version: '1.3.2',
      reference: 'ghcr.io/ctsite/icloud-vault:1.3.2',
      reason: 'none_fits',
    })
  })

  it('refuses a data folder of a newer version, with the reason that fits', () => {
    const newer = checked('install-data-newer')
    const folder = defaultConfig.folders.data
    expect(dataRefusal(newer, folder, installImage(newer))?.args).toEqual({
      version: '1.3.5',
      installs: '1.3.2',
    })
    expect(dataRefusal(newer, folder, installImage(newer))?.key).toContain(
      'the newest version this package can install',
    )
    const down = checked('install-data-newer', 'install-github-down')
    expect(dataRefusal(down, folder, installImage(down))?.key).toContain(
      "GitHub can't be asked for a newer one right now",
    )
    expect(dataRefusal(newer, '/share/Container/other', installImage(newer))).toBeNull()
  })
})

describe('the mock install', () => {
  it('pulls what the page showed, and refuses a choice that changed since', async () => {
    api.reset('fresh', 'install-newest-fits')
    await endpoints.checkUpdates()
    const image = (await endpoints.service()).image
    expect(image?.version).toBe('1.3.4')
    const stale = await endpoints
      .install(defaultConfig, 'ghcr.io/ctsite/icloud-vault:1.3.2')
      .catch((caught: unknown) => caught as ApiError)
    expect(stale).toBeInstanceOf(ApiError)
    expect(stale).toMatchObject({ status: 409, code: 'image_changed' })
    expect(api.db.jobs).toEqual([])
    const started = await endpoints.install(defaultConfig, image?.reference)
    const job = await endpoints.job(started.jobId, 0)
    expect(job.to).toBe('1.3.4')
  })

  it('refuses a data folder of a newer version on the data field', async () => {
    api.reset('fresh', 'install-data-newer')
    await endpoints.checkUpdates()
    const refused = await endpoints
      .install(defaultConfig)
      .catch((caught: unknown) => caught as ApiError)
    expect(refused).toMatchObject({ status: 422, code: 'validation' })
    expect(Object.keys((refused as ApiError).fields)).toEqual(['folders.data'])
  })
})
