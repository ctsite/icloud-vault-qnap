import { describe, expect, it } from 'vitest'

import {
  configFolderProblems,
  crumbs,
  folderProblem,
  isWithin,
  nextPhotoMount,
  normalizeFolder,
  placeProblem,
  suggestPlace,
} from './folders'

import type { Config } from '@/api/types'
import { defaultConfig } from '@/mocks/db'

function config(data: string, cache: string, ...photos: string[]): Config {
  return {
    folders: {
      data,
      cache,
      photos: photos.map((host, index) => ({
        host,
        container: index ? `/icloud${index + 1}` : '/icloud',
      })),
      certificates: '',
      extra: [],
    },
    network: defaultConfig.network,
    user: { name: 'photos', uid: 1001, gid: 100 },
  }
}

describe('folder rules', () => {
  it('normalises paths the way the manager does', () => {
    expect(normalizeFolder(' /share//Photos/./iCloud/ ')).toBe('/share/Photos/iCloud')
    expect(normalizeFolder('/share/Photos/../Archive')).toBe('/share/Archive')
    expect(normalizeFolder('/share/../../etc')).toBe('/etc')
    expect(normalizeFolder('Photos')).toBe('Photos')
  })

  it('needs a folder below a shared folder', () => {
    expect(folderProblem('')?.key).toBe('Choose a folder')
    expect(folderProblem('/share')?.key).toBe('Only folders under {path} can be used')
    expect(folderProblem('/etc/config')?.args).toEqual({ path: '/share' })
    expect(folderProblem('/share/../etc')?.key).toBe('Only folders under {path} can be used')
    expect(folderProblem('Photos/iCloud')?.key).toBe('Only folders under {path} can be used')
    expect(folderProblem('/sharex/Photos')?.key).toBe('Only folders under {path} can be used')
    expect(folderProblem('/share/Photos')).toBeNull()
    expect(folderProblem('/share/Photos/iCloud')).toBeNull()
  })

  it('refuses system folders', () => {
    for (const path of [
      '/share/.qpkg/IcloudVault',
      '/share/Photos/@Recycle',
      '/share/Photos/@Recently-Snapshot/x',
      '/share/Public/.@__thumb',
      '/share/Container/container-station-data',
      '/share/Container/container-station-data/lib',
    ]) {
      expect(folderProblem(path)?.key, path).toBe("System folders can't be used")
    }
    expect(folderProblem('/share/Container/icloud-vault')).toBeNull()
  })

  it('refuses the same folder twice and folders inside each other', () => {
    const same = configFolderProblems(config('/share/A/data', '/share/A/data/', '/share/P'))
    expect(same['folders.cache']?.key).toBe('The same folder is chosen twice')
    const nested = configFolderProblems(config('/share/P/data', '/share/C', '/share/P'))
    expect(nested['folders.photos.0.host']?.key).toBe(
      "A chosen folder can't be inside another chosen folder",
    )
    expect(nested['folders.data']?.key).toBe(
      "A chosen folder can't be inside another chosen folder",
    )
    expect(
      configFolderProblems(config('/share/A/data', '/share/A/cache', '/share/P', '/share/Q')),
    ).toEqual({})
  })

  it('does not call a sibling with a common prefix nested', () => {
    expect(isWithin('/share/Photos2', '/share/Photos')).toBe(false)
    expect(isWithin('/share/Photos/x', '/share/Photos')).toBe(true)
    expect(configFolderProblems(config('/share/Photos2', '/share/C', '/share/Photos'))).toEqual({})
  })

  it('gives each new photo folder the lowest free container path, never moving the others', () => {
    expect(nextPhotoMount([])).toBe('/icloud')
    expect(nextPhotoMount([{ host: '/share/P', container: '/icloud' }])).toBe('/icloud2')
    expect(
      nextPhotoMount([
        { host: '/share/P', container: '/icloud' },
        { host: '/share/R', container: '/icloud3' },
      ]),
    ).toBe('/icloud2')
    expect(nextPhotoMount([{ host: '/share/R', container: '/icloud2' }])).toBe('/icloud')
  })

  it('makes a breadcrumb from /share down', () => {
    expect(crumbs('/share/Photos/iCloud').map((crumb) => crumb.name)).toEqual([
      'share',
      'Photos',
      'iCloud',
    ])
    expect(crumbs('/share').map((crumb) => crumb.path)).toEqual(['/share'])
    expect(crumbs('/etc')).toEqual([{ name: 'share', path: '/share' }])
  })
})

describe('the certificate folder and the other folders', () => {
  it('may not be a data, cache or backup folder, nor hold one', () => {
    const same = config('/share/A/data', '/share/A/cache', '/share/P')
    same.folders.certificates = '/share/P'
    expect(configFolderProblems(same)['folders.certificates']).toEqual({
      key: "This is a {kind} folder; it can't also be the certificate folder. Put the certificate in another folder.",
      args: { kind: 'backup' },
    })
    const inside = config('/share/A/data', '/share/A/cache', '/share/P')
    inside.folders.certificates = '/share/A/data/tls'
    expect(configFolderProblems(inside)).toEqual({})
    const around = config('/share/A/data', '/share/B/cache', '/share/P')
    around.folders.certificates = '/share/A'
    expect(configFolderProblems(around)['folders.certificates']?.args).toEqual({
      kind: 'data',
      path: '/share/A/data',
    })
  })

  it('places other folders where Vault for iCloud has nothing of its own', () => {
    const c = config('/share/A/data', '/share/A/cache', '/share/P')
    c.folders.extra = [{ host: '/share/P/2019', container: '/mnt/2019', readOnly: true }]
    expect(configFolderProblems(c)['folders.extra.0.host']).toEqual({
      key: 'This folder is inside the {kind} folder, so Vault for iCloud already sees it, at {path}. There is no need to add it.',
      args: { kind: 'backup', path: '/icloud/2019' },
    })
    expect(placeProblem('/mnt/scan', '/share/Q/scan', [])).toBeNull()
    expect(placeProblem('mnt/scan', '/share/Q/scan', [])?.key).toBe(
      'The place starts with /, for example /mnt/import.',
    )
    expect(placeProblem('/certs/x', '/share/Q/scan', [])?.args).toEqual({ example: '/mnt/scan' })
    expect(placeProblem('/data', '/share/Q/scan', [])?.args).toEqual({
      path: '/data',
      what: 'data',
      example: '/mnt/scan',
    })
    expect(placeProblem('/icloud2/x', '/share/Q/scan', [])?.args?.what).toBe('backups')
    expect(placeProblem('/usr/local', '/share/Q/scan', [])?.args?.root).toBe('/usr')
    expect(placeProblem('/mnt/scan/a', '/share/Q/scan', ['/mnt/scan'])?.args).toEqual({
      path: '/mnt/scan',
      example: '/mnt/scan-2',
    })
    expect(suggestPlace('/share/Public/scan inbox', [])).toBe('/mnt/scan-inbox')
  })
})
