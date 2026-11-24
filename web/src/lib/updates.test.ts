import { describe, expect, it } from 'vitest'

import { planUpdates } from './updates'

import type { Updates } from '@/api/types'

const pkg = {
  version: '1.2.0',
  publishedAt: '2026-11-20T08:00:00Z',
  notesUrl: 'https://example.invalid/p',
  fileName: 'icloud-vault-qnap_1.2.0_x86_64.qpkg',
  sizeBytes: 2_100_000,
  sha256: 'ab',
}
const service = {
  version: '1.4.0',
  publishedAt: '2026-11-20T08:00:00Z',
  notesUrl: 'https://example.invalid/s',
  image: 'ghcr.io/ctsite/icloud-vault@sha256:00',
  sizeBytes: 206_000_000,
  requiresPackage: null as string | null,
}

function updates(
  withPackage: boolean,
  withService: boolean,
  requiresPackage: string | null = null,
): Updates {
  return {
    checkedAt: null,
    error: null,
    package: { current: '1.1.0', available: withPackage ? pkg : null },
    service: { current: '1.3.2', available: withService ? { ...service, requiresPackage } : null },
  }
}

describe('the update plan', () => {
  it('needs nothing when both are up to date', () => {
    expect(planUpdates(updates(false, false), '>=1.0.0, <1.5.0')).toMatchObject({
      count: 0,
      packageFirst: false,
    })
  })

  it('upgrades the package first when the new service asks for it', () => {
    const plan = planUpdates(updates(true, true, '1.2.0'), '>=1.0.0, <1.5.0')
    expect(plan).toMatchObject({
      count: 2,
      packageFirst: true,
      requiredPackage: '1.2.0',
      serviceBlocked: false,
    })
  })

  it('upgrades the package first when this package cannot run the new service', () => {
    const plan = planUpdates(updates(true, true), '>=1.0.0, <1.4.0')
    expect(plan).toMatchObject({ packageFirst: true, requiredPackage: '1.2.0' })
  })

  it('lets each go alone when they do not depend on each other', () => {
    expect(planUpdates(updates(true, true), '>=1.0.0, <1.5.0')).toMatchObject({
      count: 2,
      packageFirst: false,
      requiredPackage: null,
    })
    expect(planUpdates(updates(false, true), '>=1.0.0, <1.5.0')).toMatchObject({
      count: 1,
      serviceBlocked: false,
    })
  })

  it('blocks a service that needs a package nobody has released', () => {
    expect(planUpdates(updates(false, true, '1.2.0'), '>=1.0.0, <1.5.0')).toMatchObject({
      serviceBlocked: true,
      packageFirst: false,
    })
    expect(planUpdates(updates(true, true, '1.3.0'), '>=1.0.0, <1.5.0')).toMatchObject({
      serviceBlocked: true,
    })
  })
})
