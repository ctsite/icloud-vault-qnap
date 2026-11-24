import { describe, expect, it } from 'vitest'

import {
  configFolderProblems,
  crumbs,
  folderProblem,
  isWithin,
  nextPhotoMount,
  normalizeFolder,
} from './folders'

import type { Config } from '@/api/types'

function config(data: string, cache: string, ...photos: string[]): Config {
  return {
    folders: {
      data,
      cache,
      photos: photos.map((host, index) => ({
        host,
        container: index ? `/photos${index + 1}` : '/photos',
      })),
    },
    port: 8484,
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
    expect(nextPhotoMount([])).toBe('/photos')
    expect(nextPhotoMount([{ host: '/share/P', container: '/photos' }])).toBe('/photos2')
    expect(
      nextPhotoMount([
        { host: '/share/P', container: '/photos' },
        { host: '/share/R', container: '/photos3' },
      ]),
    ).toBe('/photos2')
    expect(nextPhotoMount([{ host: '/share/R', container: '/photos2' }])).toBe('/photos')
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
