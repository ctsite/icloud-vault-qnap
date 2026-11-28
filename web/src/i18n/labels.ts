import type { TFunction } from 'i18next'

import type { ContainerStatus, Failure, Job, JobKind } from '@/api/types'
import type { Tone } from '@/components/ui/status'
import { formatBytes } from '@/lib/format'

/*
 * Words chosen by a value. Each case is a literal call, so the extraction
 * check sees every English sentence the page can show.
 */

export function containerStatusLabel(t: TFunction, status: ContainerStatus): string {
  switch (status) {
    case 'running':
      return t('Running')
    case 'starting':
      return t('Starting')
    case 'unhealthy':
      return t('Not responding')
    case 'restarting':
      return t('Restarting')
    case 'stopped':
      return t('Stopped')
    case 'exited':
      return t('Stopped with an error')
  }
}

export const containerStatusTone: Record<ContainerStatus, Tone> = {
  running: 'ok',
  starting: 'sync',
  unhealthy: 'err',
  restarting: 'warn',
  stopped: 'off',
  exited: 'err',
}

/** A running start, stop or restart, said on the status pill. */
export function busyLabel(t: TFunction, kind: JobKind): string | null {
  switch (kind) {
    case 'start':
      return t('Starting…')
    case 'stop':
      return t('Stopping…')
    case 'restart':
      return t('Restarting…')
    case 'remove':
      return t('Removing…')
    default:
      return null
  }
}

/** What a job is doing, in one line (the banner that leads back to it). */
export function jobActivity(t: TFunction, job: Job): string {
  switch (job.kind) {
    case 'install':
      return t('Vault for iCloud is being installed')
    case 'apply':
      return t('The changes are being applied')
    case 'ports':
      return t('Vault for iCloud asked for new ports; the container is being made again')
    case 'upgrade':
      return job.origin === 'service'
        ? t('Vault for iCloud asked to upgrade to {version}; the upgrade is running', {
            version: job.to ?? '',
          })
        : t('The service is being upgraded to {version}', { version: job.to ?? '' })
    case 'package_upgrade':
      return t('This package is being upgraded to {version}', { version: job.to ?? '' })
    case 'start':
      return t('The container is starting')
    case 'stop':
      return t('The container is stopping')
    case 'restart':
      return t('The container is restarting')
    case 'remove':
      return t('The container is being removed')
  }
}

/** The title of a job's page while it runs; `version` is what an install installs. */
export function jobRunningTitle(t: TFunction, job: Job, version = ''): string {
  switch (job.kind) {
    case 'install':
      return t('Installing Vault for iCloud {version}', { version })
    case 'apply':
      return t('Applying the changes')
    case 'ports':
      return t('Changing the ports')
    case 'upgrade':
      return t('Upgrading to {version}', { version: job.to ?? '' })
    case 'package_upgrade':
      return t('Upgrading the package to {version}', { version: job.to ?? '' })
    case 'start':
      return t('Starting the container')
    case 'stop':
      return t('Stopping the container')
    case 'restart':
      return t('Restarting the container')
    case 'remove':
      return t('Removing the container')
  }
}

/** The title of a job's page once it is over. */
export function jobDoneTitle(t: TFunction, job: Job): string {
  if (job.status === 'cancelled') return t('The upgrade was cancelled')
  if (job.status !== 'succeeded') {
    switch (job.kind) {
      case 'install':
        return t("The install didn't finish")
      case 'apply':
      case 'ports':
        return t("The changes weren't applied")
      case 'upgrade':
      case 'package_upgrade':
        return t("The upgrade didn't finish")
      case 'start':
        return t("The container didn't start")
      case 'stop':
        return t("The container didn't stop")
      case 'restart':
        return t("The container didn't restart")
      case 'remove':
        return t("The container wasn't removed")
    }
  }
  switch (job.kind) {
    case 'install':
      return t('Vault for iCloud is installed')
    case 'apply':
    case 'ports':
      return t('The changes are applied')
    case 'upgrade':
      return t('Upgraded to {version}', { version: job.to ?? '' })
    case 'package_upgrade':
      return t('The package is upgraded to {version}', { version: job.to ?? '' })
    case 'start':
      return t('The container is running')
    case 'stop':
      return t('The container is stopped')
    case 'restart':
      return t('The container restarted')
    case 'remove':
      return t('The container is removed')
  }
}

/** Why a job failed, in plain words: what happened. */
export function failureReason(t: TFunction, failure: Failure, kind: JobKind): string {
  // Only an upgrade has a new version; elsewhere it is the container that failed.
  const upgrade = kind === 'upgrade'
  switch (failure.reason) {
    case 'download_failed':
      return t("The download didn't work: the NAS couldn't reach GitHub's servers.")
    case 'disk_full':
      return failure.freeBytes !== null
        ? t('There is not enough free space on the NAS for the download ({size} left).', {
            size: formatBytes(failure.freeBytes),
          })
        : t('There is not enough free space on the NAS for the download.')
    case 'port_in_use':
      return failure.port
        ? t('Something else on the NAS took port {port} in the meantime.', { port: failure.port })
        : t('Something else on the NAS took the port in the meantime.')
    case 'address_in_use':
      return failure.mac
        ? t('{address} is already used by another device (MAC address {mac}).', {
            address: failure.address ?? '',
            mac: failure.mac,
          })
        : t('{address} is already used by another container.', { address: failure.address ?? '' })
    case 'address_timeout':
      return t('The router gave no address.')
    case 'network_missing':
      return t('The NAS no longer has the network {network}.', { network: failure.network ?? '' })
    case 'folder_unwritable':
      return t("The run-as user can't write to one of the folders.")
    case 'health_timeout':
      return upgrade
        ? t("The new version didn't pass its health check within {seconds} seconds.", {
            seconds: failure.seconds ?? 120,
          })
        : t("The container didn't pass its health check within {seconds} seconds.", {
            seconds: failure.seconds ?? 120,
          })
    case 'out_of_memory':
      return upgrade
        ? t('The new version ran out of memory while starting and was stopped by the system.')
        : t('The container ran out of memory while starting and was stopped by the system.')
    case 'exited':
      return upgrade
        ? t('The new version stopped by itself (exit code {code}).', {
            code: failure.exitCode ?? 1,
          })
        : t('The container stopped by itself (exit code {code}).', { code: failure.exitCode ?? 1 })
    case 'checksum_mismatch':
      return t(
        "The downloaded file doesn't match the SHA-256 published on GitHub, so it wasn't installed.",
      )
    case 'signature_refused':
      return t('QTS refused the package because it has no valid digital signature.')
    case 'install_failed':
      return t("QTS couldn't install the package.")
    case 'docker_error':
      return t('Docker reported an error.')
    case 'unknown':
      return t('The task stopped unexpectedly.')
  }
}

/** What to do about a failure: the next step. */
export function failureAdvice(t: TFunction, failure: Failure): string {
  switch (failure.reason) {
    case 'download_failed':
      return t('Check that the NAS can reach the internet, then try again.')
    case 'disk_full':
      return t('Free some space on the system volume, then try again.')
    case 'port_in_use':
      return t('Choose another port, then try again.')
    case 'address_in_use':
      return t('Choose another address and try again.')
    case 'address_timeout':
      return t('Make sure DHCP is on for this network, or use a fixed address.')
    case 'network_missing':
      return t("Choose a network again in Settings, or use the NAS's address.")
    case 'folder_unwritable':
      return t(
        'Give the run-as user write access to the folders in File Station, or choose other folders.',
      )
    case 'health_timeout':
      return t(
        'A very large library can take longer on its first start. Look at the log, then try again.',
      )
    case 'out_of_memory':
      return t('Close apps you do not need on the NAS for now, then try again.')
    case 'exited':
      return t('The log shows why. Try again later, or tell the project what the log says.')
    case 'checksum_mismatch':
      return t('The file may have been damaged on the way. Try again.')
    case 'signature_refused':
      return t(
        'In App Center › Settings, allow apps without a valid digital signature, then try again.',
      )
    case 'install_failed':
      return t(
        'The log shows what QTS said. Try again, or install the package by hand in App Center.',
      )
    case 'docker_error':
    case 'unknown':
      return t('Look at the log, then try again.')
  }
}
