import { isNewer, satisfies } from './version'

import type { PackageRelease, ServiceRelease, Updates } from '@/api/types'

export interface UpdatePlan {
  package: PackageRelease | null
  service: ServiceRelease | null
  /** The new service needs a newer package: upgrade the package first ("Upgrade everything"). */
  packageFirst: boolean
  /** The package version the new service needs, when it is newer than this one. */
  requiredPackage: string | null
  /** The new service needs a package that has not been released. */
  serviceBlocked: boolean
  count: number
}

/** What the update card offers, and in which order. */
export function planUpdates(updates: Updates, supportedImages: string): UpdatePlan {
  const pkg = updates.package.available
  const service = updates.service.available
  let requiredPackage: string | null = null
  if (service) {
    if (service.requiresPackage && isNewer(service.requiresPackage, updates.package.current)) {
      requiredPackage = service.requiresPackage
    } else if (!satisfies(service.version, supportedImages)) {
      requiredPackage = pkg?.version ?? null
    }
  }
  const needsNewerPackage =
    !!service &&
    ((!!service.requiresPackage && isNewer(service.requiresPackage, updates.package.current)) ||
      !satisfies(service.version, supportedImages))
  const serviceBlocked =
    needsNewerPackage &&
    (!pkg || (!!service.requiresPackage && isNewer(service.requiresPackage, pkg.version)))
  return {
    package: pkg,
    service,
    packageFirst: needsNewerPackage && !serviceBlocked,
    requiredPackage,
    serviceBlocked,
    count: (pkg ? 1 : 0) + (service ? 1 : 0),
  }
}
